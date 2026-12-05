// Guest feedback.
// /public/feedback/:token  the guest's rating page (no sign-in; the token is printed on the bill and shown on the QR page)
// /feedback/...            owners and managers (feedback.manage): summary, list, alerts, per-outlet settings
import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { withContext, withoutContext } from "../db.ts";
import { assertOutlet, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { loadBranding, loadEntitlements, requireFeature } from "../lib/entitlements.ts";
import { emailLowRating, FEEDBACK_DAYS, isHappy, isLow, overallOf } from "../lib/feedback.ts";
import { conflict, HttpError, notFound } from "../lib/http.ts";
import { publish } from "../realtime.ts";

export const feedbackPublicRouter = Router();
export const feedbackRouter = Router();

const writeLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false });

/** The order behind a feedback link, if feedback is on for its restaurant and outlet. */
async function resolveToken(req: Request) {
  const token = z.string().regex(/^[a-f0-9]{20}$/).safeParse(req.params.token);
  if (!token.success) throw notFound("This feedback link is not valid");
  const row = await withoutContext(async (tx) => (await tx.query("select * from public_order_by_feedback_token($1)", [token.data])).rows[0]);
  if (!row) throw notFound("This feedback link is not valid");
  const ent = await withoutContext((tx) => loadEntitlements(tx, row.tenant_id));
  if (!ent?.features.feedback) throw notFound("Feedback is not available here");
  return { orderId: row.order_id as string, outletId: row.outlet_id as string, db: { tenantId: row.tenant_id as string, isSuperAdmin: false } };
}

/** What the guest sees: the restaurant, their order's dishes, and whether they can still rate it. */
feedbackPublicRouter.get("/:token", async (req, res) => {
  const t = await resolveToken(req);
  const data = await withContext(t.db, async (tx) => {
    const o = (await tx.query(
      `select o.id, o.order_no, o.type, o.status, o.closed_at, o.business_day::text as day, ot.name as outlet, ot.feedback_enabled, ot.google_review_url,
              tn.name as restaurant, tn.slug, dt.name as table_name
         from orders o join outlets ot on ot.id = o.outlet_id join tenants tn on tn.id = o.tenant_id left join dining_tables dt on dt.id = o.table_id
        where o.id = $1`,
      [t.orderId],
    )).rows[0];
    if (!o.feedback_enabled) throw notFound("Feedback is not available here");
    const items = (await tx.query(
      `select item_id, name, sum(qty)::int as qty from order_items where order_id = $1 and status <> 'void' group by item_id, name order by min(created_at), name`,
      [t.orderId],
    )).rows;
    const given = (await tx.query("select food, service, ambience, created_at from feedback where order_id = $1", [t.orderId])).rows[0] ?? null;
    const expired = o.closed_at && Date.now() - new Date(o.closed_at).getTime() > FEEDBACK_DAYS * 86400000;
    const state = given ? "done" : o.status !== "paid" ? "not_paid" : expired ? "expired" : "open";
    return {
      restaurant: o.restaurant, outlet: o.outlet, branding: await loadBranding(tx, o.slug),
      order: { orderNo: o.order_no, type: o.type, day: o.day, table: o.table_name },
      items: items.map((i) => ({ itemId: i.item_id, name: i.name, qty: i.qty })),
      state,
      // Shown after rating: to every guest, never only to happy ones (Google forbids review gating).
      googleReviewUrl: state === "done" ? o.google_review_url : null,
    };
  });
  res.json(data);
});

const score = z.number().int().min(1).max(5);
const feedbackInput = z.object({
  food: score,
  service: score,
  ambience: score.optional().nullable(),
  comment: z.string().trim().max(1000).optional(),
  name: z.string().trim().max(60).optional(),
  phone: z.string().trim().regex(/^[+\d][\d\s-]{5,18}$/, "Enter a phone number, or leave it empty").optional().or(z.literal("")),
  dishes: z.array(z.object({ name: z.string().trim().min(1).max(120), liked: z.boolean() })).max(30).default([]),
  source: z.enum(["qr", "receipt"]).default("receipt"),
});

feedbackPublicRouter.post("/:token", writeLimiter, async (req, res) => {
  const t = await resolveToken(req);
  const input = feedbackInput.parse(req.body);
  const result = await withContext(t.db, async (tx) => {
    const o = (await tx.query(
      `select o.*, ot.feedback_enabled, ot.google_review_url from orders o join outlets ot on ot.id = o.outlet_id where o.id = $1 for update of o`,
      [t.orderId],
    )).rows[0];
    if (!o.feedback_enabled) throw notFound("Feedback is not available here");
    if (o.status !== "paid") throw conflict("You can rate your visit once the bill is paid.");
    if (o.closed_at && Date.now() - new Date(o.closed_at).getTime() > FEEDBACK_DAYS * 86400000) {
      throw new HttpError(410, `Feedback closes ${FEEDBACK_DAYS} days after the visit.`, "expired");
    }
    if ((await tx.query("select 1 from feedback where order_id = $1", [t.orderId])).rows[0]) throw conflict("Thank you, we already have your feedback for this visit.");
    // Ambience is for guests who ate in.
    const ambience = o.type === "dine_in" ? input.ambience ?? null : null;
    if (o.type === "dine_in" && !ambience) throw new HttpError(400, "Please rate the ambience too", "validation");
    const s = { food: input.food, service: input.service, ambience };
    const low = isLow(s);
    // Only dishes that were on this order can be liked or disliked.
    const onOrder = new Map((await tx.query<{ item_id: string | null; name: string }>(
      "select distinct item_id, name from order_items where order_id = $1 and status <> 'void'", [t.orderId],
    )).rows.map((r) => [r.name, r.item_id]));
    const f = (await tx.query(
      `insert into feedback (tenant_id, outlet_id, order_id, table_id, waiter_id, food, service, ambience, overall, comment, guest_name, guest_phone,
                             source, alert, alert_status)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
      [o.tenant_id, o.outlet_id, o.id, o.table_id, o.waiter_id, s.food, s.service, s.ambience, overallOf(s), input.comment || null,
        input.name || null, input.phone || null, input.source, low, low ? "open" : null],
    )).rows[0];
    for (const d of input.dishes) {
      if (!onOrder.has(d.name)) continue;
      await tx.query("insert into feedback_items (feedback_id, tenant_id, item_id, name, liked) values ($1,$2,$3,$4,$5) on conflict do nothing",
        [f.id, o.tenant_id, onOrder.get(d.name), d.name, d.liked]);
    }
    return { id: f.id as string, outletId: o.outlet_id as string, low, happy: isHappy(s), googleReviewUrl: o.google_review_url as string | null };
  });
  publish({ kind: "feedback", outletId: result.outletId });
  if (result.low) {
    // After the guest's answer is safe: email the owner and managers (never fails the guest's request).
    withContext(t.db, (tx) => emailLowRating(tx, result.id)).catch((e) => console.error("feedback alert email:", e));
  }
  res.status(201).json({ happy: result.happy, low: result.low, googleReviewUrl: result.googleReviewUrl });
});

/** The guest tapped "Review us on Google". */
feedbackPublicRouter.post("/:token/google", writeLimiter, async (req, res) => {
  const t = await resolveToken(req);
  await withContext(t.db, (tx) => tx.query("update feedback set google_clicked_at = coalesce(google_clicked_at, now()) where order_id = $1", [t.orderId]));
  res.json({ ok: true });
});

// Owners and managers ---------------------------------------------------------------------------

feedbackRouter.use(requireAuth, requireTenantUser, requireFeature("feedback"), requirePermission("feedback.manage"));

const scopeQuery = z.object({ outletId: z.string().uuid().optional(), days: z.coerce.number().int().refine((d) => [7, 30, 90, 365].includes(d)).default(30) });

function outletsFor(auth: NonNullable<Request["auth"]>, outletId?: string) {
  if (outletId) {
    assertOutlet(auth, outletId);
    return [outletId];
  }
  return auth.outletIds;
}

const avg = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);

/** Headline figures, weekly trend, by waiter and by dish for the chosen outlets and period. */
feedbackRouter.get("/summary", async (req, res) => {
  const q = scopeQuery.parse(req.query);
  const auth = req.auth!;
  const ids = outletsFor(auth, q.outletId);
  const data = await withContext(auth.db, async (tx) => {
    const since = `now() - make_interval(days => $2)`;
    const k = (await tx.query(
      `select count(*)::int as responses, avg(food) as food, avg(service) as service, avg(ambience) as ambience, avg(overall) as overall,
              count(*) filter (where food >= 4 and service >= 4 and coalesce(ambience, 5) >= 4 and overall >= 4.5)::int as happy,
              count(*) filter (where alert)::int as low,
              count(*) filter (where alert_status = 'open')::int as open_alerts,
              count(*) filter (where google_clicked_at is not null)::int as google_clicks
         from feedback where outlet_id = any($1::uuid[]) and created_at > ${since}`,
      [ids, q.days],
    )).rows[0];
    const paid = (await tx.query(
      `select count(*)::int as n from orders where outlet_id = any($1::uuid[]) and status = 'paid' and closed_at > ${since}`, [ids, q.days],
    )).rows[0].n;
    const trend = (await tx.query(
      `select to_char(date_trunc('week', created_at at time zone 'Asia/Kolkata'), 'YYYY-MM-DD') as week, count(*)::int as responses,
              avg(food) as food, avg(service) as service, avg(ambience) as ambience, avg(overall) as overall
         from feedback where outlet_id = any($1::uuid[]) and created_at > now() - interval '12 weeks'
        group by 1 order by 1`,
      [ids],
    )).rows.map((r) => ({ week: r.week, responses: r.responses, food: avg(r.food), service: avg(r.service), ambience: avg(r.ambience), overall: avg(r.overall) }));
    const byWaiter = (await tx.query(
      `select u.name, count(*)::int as responses, avg(f.service) as service, avg(f.overall) as overall, count(*) filter (where f.alert)::int as low
         from feedback f join users u on u.id = f.waiter_id
        where f.outlet_id = any($1::uuid[]) and f.created_at > ${since} group by u.name order by avg(f.service) desc, count(*) desc`,
      [ids, q.days],
    )).rows.map((r) => ({ name: r.name, responses: r.responses, service: avg(r.service), overall: avg(r.overall), low: r.low }));
    // Dishes: liked/disliked by guests, and the average food rating of the visits they were part of.
    const byDish = (await tx.query(
      `with rated as (
         select f.id, f.food from feedback f where f.outlet_id = any($1::uuid[]) and f.created_at > ${since}),
       dishes as (
         select distinct r.id, r.food, oi.name from rated r join feedback f on f.id = r.id join order_items oi on oi.order_id = f.order_id and oi.status <> 'void')
       select d.name, count(*)::int as visits, avg(d.food) as food,
              (select count(*) from feedback_items fi join rated r on r.id = fi.feedback_id where fi.name = d.name and fi.liked)::int as liked,
              (select count(*) from feedback_items fi join rated r on r.id = fi.feedback_id where fi.name = d.name and not fi.liked)::int as disliked
         from dishes d group by d.name order by count(*) desc, d.name limit 40`,
      [ids, q.days],
    )).rows.map((r) => ({ name: r.name, visits: r.visits, food: avg(r.food), liked: r.liked, disliked: r.disliked }));
    return {
      responses: k.responses, paidOrders: paid, responseRate: paid ? Math.round((k.responses / paid) * 1000) / 10 : null,
      food: avg(k.food), service: avg(k.service), ambience: avg(k.ambience), overall: avg(k.overall),
      happy: k.happy, low: k.low, openAlerts: k.open_alerts, googleClicks: k.google_clicks,
      trend, byWaiter, byDish,
    };
  });
  res.json(data);
});

/** Feedback, newest first; `low` lists low ratings only, `open` only those not yet resolved. */
feedbackRouter.get("/list", async (req, res) => {
  const q = scopeQuery.extend({ filter: z.enum(["all", "low", "open"]).default("all"), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
  const auth = req.auth!;
  const ids = outletsFor(auth, q.outletId);
  const rows = await withContext(auth.db, async (tx) =>
    (await tx.query(
      `select f.id, f.food, f.service, f.ambience, f.overall, f.comment, f.guest_name, f.guest_phone, f.source, f.alert, f.alert_status,
              f.resolution_note, f.resolved_at, r.name as resolved_by_name, f.google_clicked_at, f.created_at,
              o.order_no, o.type, o.total, o.business_day::text as day, ot.name as outlet, t.name as table_name, w.name as waiter,
              coalesce((select json_agg(distinct oi.name) from order_items oi where oi.order_id = o.id and oi.status <> 'void'), '[]') as dishes,
              coalesce((select json_agg(fi.name) from feedback_items fi where fi.feedback_id = f.id and fi.liked), '[]') as liked,
              coalesce((select json_agg(fi.name) from feedback_items fi where fi.feedback_id = f.id and not fi.liked), '[]') as disliked
         from feedback f join orders o on o.id = f.order_id join outlets ot on ot.id = f.outlet_id
         left join dining_tables t on t.id = f.table_id left join users w on w.id = f.waiter_id left join users r on r.id = f.resolved_by
        where f.outlet_id = any($1::uuid[])
          and (${q.filter === "open" ? "f.alert_status = 'open'" : `f.created_at > now() - make_interval(days => $3)${q.filter === "low" ? " and f.alert" : ""}`})
        order by f.created_at desc limit $2`,
      q.filter === "open" ? [ids, q.limit] : [ids, q.limit, q.days],
    )).rows);
  res.json({ feedback: rows });
});

/** Open low-rating alerts at the caller's outlets (for the badge). */
feedbackRouter.get("/alerts/count", async (req, res) => {
  const auth = req.auth!;
  const n = await withContext(auth.db, async (tx) =>
    (await tx.query("select count(*)::int as n from feedback where outlet_id = any($1::uuid[]) and alert_status = 'open'", [auth.outletIds])).rows[0].n);
  res.json({ open: n });
});

feedbackRouter.post("/:id/resolve", async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { note } = z.object({ note: z.string().trim().min(3, "Say what was done, e.g. called the guest and offered a free dessert").max(500) }).parse(req.body);
  const auth = req.auth!;
  const outletId = await withContext(auth.db, async (tx) => {
    const f = (await tx.query("select outlet_id, alert_status from feedback where id = $1 for update", [id])).rows[0];
    if (!f) throw notFound("Feedback not found");
    assertOutlet(auth, f.outlet_id);
    if (f.alert_status !== "open") throw conflict("This alert is already resolved");
    await tx.query("update feedback set alert_status = 'resolved', resolved_by = $2, resolved_at = now(), resolution_note = $3 where id = $1", [id, auth.id, note]);
    await audit(tx, req, { action: "feedback.resolve", entity: "feedback", entityId: id, outletId: f.outlet_id, meta: { note } });
    return f.outlet_id as string;
  });
  publish({ kind: "feedback", outletId });
  res.json({ ok: true });
});

feedbackRouter.get("/settings", async (req, res) => {
  const { outletId } = z.object({ outletId: z.string().uuid() }).parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, outletId);
  const s = await withContext(auth.db, async (tx) =>
    (await tx.query("select feedback_enabled, google_review_url from outlets where id = $1", [outletId])).rows[0]);
  res.json({ enabled: s.feedback_enabled, googleReviewUrl: s.google_review_url });
});

feedbackRouter.put("/settings", async (req, res) => {
  const input = z.object({
    outletId: z.string().uuid(),
    enabled: z.boolean(),
    googleReviewUrl: z.string().trim().max(500).url().refine((u) => u.startsWith("https://"), "Use the https:// link from Google").nullable().or(z.literal("")),
  }).parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  await withContext(auth.db, async (tx) => {
    await tx.query("update outlets set feedback_enabled = $2, google_review_url = $3 where id = $1", [input.outletId, input.enabled, input.googleReviewUrl || null]);
    await audit(tx, req, { action: "feedback.settings", entity: "outlet", entityId: input.outletId, outletId: input.outletId, meta: { enabled: input.enabled, googleReviewUrl: input.googleReviewUrl || null } });
  });
  res.json({ enabled: input.enabled, googleReviewUrl: input.googleReviewUrl || null });
});
