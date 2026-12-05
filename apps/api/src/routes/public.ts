// Guest QR ordering: no account. The table's QR token is the only key, and it maps to exactly
// one table, so a guest can only see the menu and the running order of the table they sit at.
import { Router, type Request } from "express";
import rateLimit from "express-rate-limit";
import { assertOrderDayOpen } from "../lib/dayclose.ts";
import { z } from "zod";
import { withContext, withoutContext } from "../db.ts";
import { HttpError, badRequest, notFound, conflict } from "../lib/http.ts";
import { billOrder, insertLines, nextCounter, priceLines, recalcOrder, round2, sendToKitchen } from "../lib/orders.ts";
import { capturePayment, createProviderOrder, hmacHex, loadCreds, safeEqualHex } from "../lib/payments.ts";
import { publish } from "../realtime.ts";
import { countersOffline } from "../lib/offline.ts";
import { loadBranding, loadEntitlements } from "../lib/entitlements.ts";
import { loadMenu } from "./menu.ts";
import { lineSchema } from "./orders.ts";

export const publicRouter = Router();
publicRouter.use(rateLimit({ windowMs: 60 * 1000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false }));
const writeLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false });

async function resolveTable(req: Request) {
  const token = z.string().regex(/^[a-f0-9]{24}$/).safeParse(req.params.token);
  if (!token.success) throw notFound("This QR code is not valid");
  const row = await withoutContext(async (tx) => (await tx.query("select * from public_table_by_token($1)", [token.data])).rows[0]);
  if (!row) throw notFound("This QR code is not active. Please ask the staff.");
  const ent = await withoutContext((tx) => loadEntitlements(tx, row.tenant_id));
  // QR ordering off in the plan: the code behaves as if it did not exist.
  if (!ent?.features.qr_ordering) throw notFound("QR ordering is not available here. Please ask the staff.");
  return { tableId: row.table_id as string, outletId: row.outlet_id as string, ent, db: { tenantId: row.tenant_id as string, isSuperAdmin: false } };
}

const SLUG = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,40}$/);

/** Restaurant branding for its own screens (null when its plan has no custom branding). */
publicRouter.get("/branding/:slug", async (req, res) => {
  const slug = SLUG.safeParse(req.params.slug);
  if (!slug.success) throw notFound("Restaurant not found");
  res.json({ branding: await withoutContext((tx) => loadBranding(tx, slug.data)) });
});

publicRouter.get("/branding/:slug/logo", async (req, res) => {
  const slug = SLUG.safeParse(req.params.slug);
  if (!slug.success) throw notFound("Logo not found");
  const row = await withoutContext(async (tx) => (await tx.query("select logo, logo_mime from public_branding_by_slug($1)", [slug.data])).rows[0]);
  if (!row?.logo) throw notFound("Logo not found");
  res.setHeader("content-type", row.logo_mime);
  res.setHeader("cache-control", "public, max-age=86400, immutable");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("cross-origin-resource-policy", "cross-origin");
  res.send(row.logo);
});

/** Only what a guest should see: no staff names, ids of other tables or internal notes. */
const GUEST_ORDER_SQL = `
  select o.id, o.order_no, o.status, o.subtotal, o.discount, o.service_charge, o.tax_total, o.round_off, o.total, o.paid_total,
         coalesce(json_agg(json_build_object('id', oi.id, 'name', oi.name, 'variant', oi.variant_name, 'addons', oi.addons, 'combo', oi.combo,
           'qty', oi.qty, 'unit_price', oi.unit_price, 'status', oi.status, 'notes', oi.notes) order by oi.created_at)
           filter (where oi.id is not null and oi.status <> 'void'), '[]') as items
    from orders o left join order_items oi on oi.order_id = o.id
   where o.table_id = $1 and o.status in ('open', 'billed')
   group by o.id`;

/** Restaurant login page: shows the restaurant's name and outlets (for staff PIN). Unknown or suspended → 404. */
publicRouter.get("/restaurants/:slug", async (req, res) => {
  const slug = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{1,40}$/).safeParse(req.params.slug);
  if (!slug.success) throw notFound("Restaurant not found");
  const row = await withoutContext(async (tx) => (await tx.query("select * from public_restaurant_by_slug($1)", [slug.data])).rows[0]);
  if (!row) throw notFound("Restaurant not found");
  res.json({ restaurant: row });
});

publicRouter.get("/t/:token", async (req, res) => {
  const t = await resolveTable(req);
  const data = await withContext(t.db, async (tx) => {
    const info = (await tx.query(
      `select tn.name as restaurant, tn.slug, o.name as outlet, o.address, o.service_charge_pct, o.kitchen_screen, o.feedback_enabled, dt.name as table_name
         from dining_tables dt join outlets o on o.id = dt.outlet_id join tenants tn on tn.id = dt.tenant_id where dt.id = $1`,
      [t.tableId],
    )).rows[0];
    const menu = await loadMenu(tx, t.outletId, { activeOnly: true });
    const order = (await tx.query(GUEST_ORDER_SQL, [t.tableId])).rows[0] ?? null;
    const requests = (await tx.query("select type from service_requests where table_id = $1 and status = 'open'", [t.tableId])).rows.map((r) => r.type);
    const onlinePay = t.ent.features.online_payments && !!(await tx.query("select 1 from tenant_payment_settings where is_enabled")).rows[0];
    const branding = await loadBranding(tx, info.slug);
    // Guests only see what is being served right now (e.g. Breakfast only in the morning).
    // Statuses the guest can see: with a kitchen screen also "Cooking" and "Ready".
    info.kitchen_screen = !!info.kitchen_screen && !!t.ent.features.kitchen_display;
    // Just paid and nothing new ordered: offer the guests their order's feedback link (for 45 minutes, unrated only).
    const feedback = !order && t.ent.features.feedback && info.feedback_enabled
      ? (await tx.query(
          `select o.feedback_token as token, o.order_no from orders o
            where o.table_id = $1 and o.status = 'paid' and o.closed_at > now() - interval '45 minutes'
              and not exists (select 1 from feedback f where f.order_id = o.id)
            order by o.closed_at desc limit 1`,
          [t.tableId],
        )).rows[0] ?? null
      : null;
    delete info.feedback_enabled;
    // The counter is offline: nobody would see or print a guest's order, so ordering and paying from the phone pause.
    const paused = await countersOffline(tx, t.outletId);
    return { info, feedback, paused, menu: menu.filter((c) => c.items.length && c.open_now), order, openRequests: requests, onlinePay, branding, guestOrdering: t.ent.features.guest_ordering };
  });
  res.json(data);
});

/** Guest orders and online payments wait while the outlet's counter is offline. */
async function assertCountersOnline(t: { db: { tenantId: string; isSuperAdmin: boolean }; outletId: string }) {
  if (await withContext(t.db, (tx) => countersOffline(tx, t.outletId))) {
    throw new HttpError(409, "The restaurant's counter is offline for a moment, so ordering and paying from your phone are paused. Your waiter can take your order.", "counters_offline");
  }
}

publicRouter.post("/t/:token/orders", writeLimiter, async (req, res) => {
  const t = await resolveTable(req);
  await assertCountersOnline(t);
  // Waiter-only restaurants: guests can see the menu but every order goes through staff.
  if (!t.ent.features.guest_ordering) throw new HttpError(403, "Ordering from your phone is off here. Please tell your waiter what you would like.", "guest_ordering_off");
  const input = z.object({
    items: z.array(lineSchema).min(1).max(30),
    guestName: z.string().trim().max(60).optional(),
  }).parse(req.body);
  const result = await withContext(t.db, async (tx) => {
    const lines = await priceLines(tx, t.outletId, input.items, "dine_in");
    let order = (await tx.query("select * from orders where table_id = $1 and status in ('open', 'billed') for update", [t.tableId])).rows[0];
    if (order?.status === "billed") throw conflict("Your bill has been printed. Please ask the staff to add more items.");
    if (order) await assertOrderDayOpen(tx, order.id);
    if (!order) {
      const { value, day } = await nextCounter(tx, t.outletId, "order");
      order = (await tx.query(
        `insert into orders (tenant_id, outlet_id, order_no, business_day, type, source, table_id, customer_name)
         values ($1,$2,$3,$4,'dine_in','qr',$5,$6) returning *`,
        [t.db.tenantId, t.outletId, value, day, t.tableId, input.guestName ?? null],
      )).rows[0];
    }
    // Every order goes straight to the kitchen; staff can still cancel a wrong item.
    await insertLines(tx, t.db.tenantId, order.id, lines, { status: "new", addedBy: null, source: "qr" });
    await sendToKitchen(tx, order, null);
    await recalcOrder(tx, order.id);
    await tx.query(
      `insert into audit_logs (tenant_id, outlet_id, action, entity, entity_id, meta, ip)
       values ($1, $2, 'order.qr_items', 'order', $3, $4, $5)`,
      [t.db.tenantId, t.outletId, order.id, JSON.stringify({ count: lines.length }), req.ip ?? null],
    );
    return { orderId: order.id as string };
  });
  publish({ kind: "kot", outletId: t.outletId, orderId: result.orderId, tableId: t.tableId });
  res.status(201).json({ ok: true });
});

/**
 * Starts an online payment for this table's bill. An open order is billed first (that freezes it).
 * Returns what Razorpay Checkout needs; the amount is decided here, never by the browser.
 */
publicRouter.post("/t/:token/pay", writeLimiter, async (req, res) => {
  await assertCountersOnline(await resolveTable(req));
  const t = await resolveTable(req);
  const { tip } = z.object({ tip: z.number().min(0).max(100_000).default(0) }).parse(req.body);
  const result = await withContext(t.db, async (tx) => {
    if (!t.ent.features.online_payments) throw conflict("Online payment is not available here. Please pay at the counter.");
    const creds = await loadCreds(tx);
    if (!creds) throw conflict("Online payment is not available here. Please pay at the counter.");
    const order = (await tx.query("select * from orders where table_id = $1 and status in ('open', 'billed') for update", [t.tableId])).rows[0];
    if (!order) throw notFound("There is no running bill for this table");
    await assertOrderDayOpen(tx, order.id);
    if (order.status === "open") await billOrder(tx, order);
    const fresh = (await tx.query("select total, paid_total, invoice_no, order_no from orders where id = $1", [order.id])).rows[0];
    const due = round2(Number(fresh.total) - Number(fresh.paid_total));
    if (due <= 0) throw conflict("This bill is already paid");
    if (tip > due) throw badRequest("Tip looks too high");
    const amountPaise = Math.round((due + tip) * 100);

    // Reuse a payment the guest already started for the same amount (e.g. they closed Checkout and retried).
    const existing = (await tx.query(
      `select provider_order_id from payments where order_id = $1 and status = 'pending' and method = 'online'
          and amount = $2 and tip = $3 and created_at > now() - interval '15 minutes' order by created_at desc limit 1`,
      [order.id, due, tip],
    )).rows[0];
    let providerOrderId = existing?.provider_order_id as string | undefined;
    if (!providerOrderId) {
      const rp = await createProviderOrder(creds, amountPaise, fresh.invoice_no, { order_id: order.id, table: t.tableId });
      providerOrderId = rp.id;
      await tx.query(
        `insert into payments (tenant_id, outlet_id, order_id, method, amount, tip, status, provider_order_id, source)
         values ($1, $2, $3, 'online', $4, $5, 'pending', $6, 'qr')`,
        [t.db.tenantId, t.outletId, order.id, due, tip, providerOrderId],
      );
    }
    const info = (await tx.query("select tn.name from tenants tn where tn.id = $1", [t.db.tenantId])).rows[0];
    return { keyId: creds.keyId, providerOrderId, amountPaise, name: info.name, description: `Bill ${fresh.invoice_no}`, orderId: order.id as string };
  });
  publish({ kind: "order", outletId: t.outletId, orderId: result.orderId, tableId: t.tableId });
  const { orderId: _o, ...checkout } = result;
  res.status(201).json(checkout);
});

/** Called by the guest's browser after Checkout succeeds. The signature proves Razorpay saw the payment. */
publicRouter.post("/t/:token/pay/verify", writeLimiter, async (req, res) => {
  const t = await resolveTable(req);
  const input = z.object({
    razorpay_order_id: z.string().min(5).max(60),
    razorpay_payment_id: z.string().min(5).max(60),
    razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/),
  }).parse(req.body);
  const result = await withContext(t.db, async (tx) => {
    const p = (await tx.query(
      `select p.amount, p.tip from payments p join orders o on o.id = p.order_id
        where p.provider_order_id = $1 and o.table_id = $2`,
      [input.razorpay_order_id, t.tableId],
    )).rows[0];
    if (!p) throw notFound("Payment not found for this table");
    const creds = await loadCreds(tx);
    if (!creds) throw conflict("Online payment is not available");
    const expected = hmacHex(creds.keySecret, `${input.razorpay_order_id}|${input.razorpay_payment_id}`);
    if (!safeEqualHex(expected, input.razorpay_signature)) throw badRequest("Payment could not be verified");
    return capturePayment(tx, input.razorpay_order_id, input.razorpay_payment_id, Math.round((Number(p.amount) + Number(p.tip)) * 100));
  });
  if (result.changed) publish({ kind: "order", outletId: result.outletId, orderId: result.orderId, tableId: t.tableId });
  res.json({ ok: true });
});

publicRouter.post("/t/:token/requests", writeLimiter, async (req, res) => {
  const t = await resolveTable(req);
  const { type } = z.object({ type: z.enum(["call_waiter", "bill", "water"]) }).parse(req.body);
  await withContext(t.db, async (tx) => {
    const open = (await tx.query("select id from service_requests where table_id = $1 and type = $2 and status = 'open'", [t.tableId, type])).rows[0];
    if (!open) {
      await tx.query("insert into service_requests (tenant_id, outlet_id, table_id, type) values ($1,$2,$3,$4)",
        [t.db.tenantId, t.outletId, t.tableId, type]);
    }
  });
  publish({ kind: "request", outletId: t.outletId, tableId: t.tableId });
  res.status(201).json({ ok: true });
});

/** Dish photos for the guest QR menu and staff apps. Long-cached: the URL carries a version. */
publicRouter.get("/menu-photos/:itemId", async (req, res) => {
  const id = z.string().uuid().safeParse(req.params.itemId);
  if (!id.success) throw notFound("Photo not found");
  const row = await withoutContext(async (tx) => (await tx.query("select * from public_menu_photo($1)", [id.data])).rows[0]);
  if (!row) throw notFound("Photo not found");
  res.setHeader("content-type", row.photo_mime);
  res.setHeader("cache-control", "public, max-age=604800, immutable");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("cross-origin-resource-policy", "cross-origin");
  res.send(row.photo);
});
