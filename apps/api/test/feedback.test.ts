// Guest feedback: the rules, the guest page (paid only, once, 7 days, ambience for dine-in, dishes from the order),
// low-rating alerts and emails, the Google link for every guest (no review gating), the QR page prompt, the link and
// QR code on the printed bill, the dashboard summary, resolving alerts, settings, plan switch and tenant isolation.
// Works on the Koramangala outlet and resets its orders before and after.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { isHappy, isLow, overallOf } from "../src/lib/feedback.ts";
import { outbox } from "../src/lib/mailer.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let ownerId = "";
let manager = "";
let managerId = "";
let urban = "";
let admin = "";
let spiceId = "";
let kor = "";
let table: { id: string; qr_token: string; name: string };
const dish: Record<string, string> = {};
const SUPER = { tenantId: null, isSuperAdmin: true } as const;
const GOOGLE = "https://g.page/r/spice-garden-koramangala/review";
let ipSeq = 1;

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: {
      "content-type": "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
      // Guests come from many phones: a different address per call keeps the per-IP limit out of the way.
      "x-forwarded-for": `10.9.${Math.floor(ipSeq / 250)}.${ipSeq++ % 250}`,
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}
const login = async (email: string, password: string, tenantSlug: string) =>
  (await call("/auth/login", { method: "POST", body: { email, password, tenantSlug } })).body as { token: string; user: { id: string; tenantId: string } };

async function resetOutlet() {
  await withContext(SUPER, async (tx) => {
    await tx.query("delete from orders where outlet_id = $1", [kor]);
    await tx.query("delete from outlet_counters where outlet_id = $1", [kor]);
    await tx.query("delete from business_days where outlet_id = $1", [kor]);
    await tx.query("delete from printers where outlet_id = $1", [kor]);
    await tx.query("update outlets set feedback_enabled = true, google_review_url = null where id = $1", [kor]);
  });
}

/** A paid order. Dine-in at the test table, or takeaway. Returns the order with its feedback token. */
async function paidOrder(type: "dine_in" | "takeaway", items: [string, number][]) {
  const o = await call("/orders", { method: "POST", token: owner, body: { outletId: kor, type, ...(type === "dine_in" ? { tableId: table.id, guests: 2 } : {}), items: items.map(([n, qty]) => ({ itemId: dish[n], qty })) } });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  const billed = await call(`/orders/${o.body.order.id}/bill`, { method: "POST", token: owner });
  const paid = await call(`/orders/${o.body.order.id}/payments`, { method: "POST", token: owner, body: { method: "upi", amount: Number(billed.body.order.total) } });
  assert.equal(paid.body.order.status, "paid");
  return paid.body.order as { id: string; feedback_token: string; feedback_on: boolean; order_no: number };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const o = await login("owner@spicegarden.test", "Owner!2026", "sg883456");
  owner = o.token; ownerId = o.user.id; spiceId = o.user.tenantId;
  const m = await login("manager@spicegarden.test", "Manager!2026", "sg883456");
  manager = m.token; managerId = m.user.id;
  urban = (await login("owner@urbanbites.test", "Owner!2026", "ub894210")).token;
  admin = (await call("/auth/platform/login", { method: "POST", body: { email: process.env.SEED_SUPERADMIN_EMAIL, password: process.env.SEED_SUPERADMIN_PASSWORD } })).body.token;
  kor = (await call("/outlets", { token: owner })).body.outlets.find((x: any) => x.code === "BLR-KOR").id;
  const menu = (await call(`/menu?outletId=${kor}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
  for (const n of ["Butter Naan", "Masala Chaas", "Dal Makhani"]) dish[n] = menu.find((i: any) => i.name === n).id;
  table = (await call(`/tables?outletId=${kor}`, { token: owner })).body.tables[0];
  // The manager works at Indiranagar in the seed; add Koramangala so they get its alerts.
  await withContext(SUPER, (tx) => tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3) on conflict do nothing", [spiceId, managerId, kor]));
  manager = (await login("manager@spicegarden.test", "Manager!2026", "sg883456")).token;
  await resetOutlet();
  process.env.SMTP_URL = "test:outbox";
});

after(async () => {
  await resetOutlet();
  await withContext(SUPER, (tx) => tx.query("delete from user_outlets where user_id = $1 and outlet_id = $2", [managerId, kor]));
  await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { feedback: null } } });
  delete process.env.SMTP_URL;
  server.close();
  await pool.end();
});

describe("rules", () => {
  it("low when any score is 2 or less; happy when all are 4+ and the average is 4.5+", () => {
    assert.equal(overallOf({ food: 5, service: 4, ambience: null }), 4.5);
    assert.equal(overallOf({ food: 5, service: 4, ambience: 4 }), 4.33);
    assert.equal(isLow({ food: 5, service: 2, ambience: 5 }), true);
    assert.equal(isLow({ food: 3, service: 3, ambience: 3 }), false);
    assert.equal(isHappy({ food: 5, service: 4, ambience: null }), true);
    assert.equal(isHappy({ food: 5, service: 4, ambience: 4 }), false, "4.33 average");
    assert.equal(isHappy({ food: 5, service: 5, ambience: 3 }), false, "one score under 4");
  });
});

describe("the guest's feedback page", () => {
  let dineIn: { id: string; feedback_token: string };

  it("only after the bill is paid", async () => {
    const o = await call("/orders", { method: "POST", token: owner, body: { outletId: kor, type: "takeaway", items: [{ itemId: dish["Butter Naan"], qty: 1 }] } });
    const token = o.body.order.feedback_token;
    assert.match(token, /^[a-f0-9]{20}$/);
    assert.equal((await call(`/public/feedback/${token}`)).body.state, "not_paid");
    assert.equal((await call(`/public/feedback/${token}`, { method: "POST", body: { food: 5, service: 5 } })).status, 409);
  });

  it("shows the restaurant and the order's dishes, never staff details", async () => {
    await call("/feedback/settings", { method: "PUT", token: owner, body: { outletId: kor, enabled: true, googleReviewUrl: GOOGLE } });
    dineIn = await paidOrder("dine_in", [["Butter Naan", 2], ["Masala Chaas", 1]]);
    assert.equal((dineIn as any).feedback_on, true);
    const r = await call(`/public/feedback/${dineIn.feedback_token}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.state, "open");
    assert.equal(r.body.restaurant, "Spice Garden");
    assert.equal(r.body.order.table, table.name);
    assert.deepEqual(r.body.items.map((i: any) => [i.name, i.qty]), [["Butter Naan", 2], ["Masala Chaas", 1]]);
    assert.equal(r.body.googleReviewUrl, null, "the Google link comes after rating");
    assert.ok(!JSON.stringify(r.body).includes("Asha"), "no staff names");
  });

  it("dine-in asks for ambience; a happy guest gets the Google link prominently", async () => {
    assert.equal((await call(`/public/feedback/${dineIn.feedback_token}`, { method: "POST", body: { food: 5, service: 5 } })).status, 400);
    const r = await call(`/public/feedback/${dineIn.feedback_token}`, {
      method: "POST",
      body: { food: 5, service: 5, ambience: 4, comment: "Lovely naan", dishes: [{ name: "Butter Naan", liked: true }, { name: "Masala Chaas", liked: false }, { name: "Not on this order", liked: true }], source: "qr" },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.happy, r.body.low, r.body.googleReviewUrl], [true, false, GOOGLE]);
    const row = (await withContext(SUPER, (tx) => tx.query("select * from feedback where order_id = $1", [dineIn.id]))).rows[0];
    assert.deepEqual([row.table_id, row.waiter_id, Number(row.overall), row.source, row.alert], [table.id, ownerId, 4.67, "qr", false]);
    const items = (await withContext(SUPER, (tx) => tx.query("select name, liked, item_id from feedback_items where feedback_id = $1 order by name", [row.id]))).rows;
    assert.deepEqual(items.map((i) => [i.name, i.liked]), [["Butter Naan", true], ["Masala Chaas", false]], "a dish not on the order is ignored");
    assert.equal(items[0].item_id, dish["Butter Naan"]);
  });

  it("once per order", async () => {
    const again = await call(`/public/feedback/${dineIn.feedback_token}`, { method: "POST", body: { food: 1, service: 1, ambience: 1 } });
    assert.equal(again.status, 409);
    const r = await call(`/public/feedback/${dineIn.feedback_token}`);
    assert.equal(r.body.state, "done");
    assert.equal(r.body.googleReviewUrl, GOOGLE);
  });

  it("a low rating opens an alert and emails the owner and the outlet's managers; the Google link is still offered", async () => {
    outbox.length = 0;
    const o = await paidOrder("takeaway", [["Dal Makhani", 1]]);
    const r = await call(`/public/feedback/${o.feedback_token}`, {
      method: "POST", body: { food: 2, service: 4, ambience: 5, comment: "Cold dal", phone: "+91 98450 12345", dishes: [{ name: "Dal Makhani", liked: false }] },
    });
    assert.equal(r.status, 201);
    assert.deepEqual([r.body.low, r.body.happy], [true, false]);
    assert.equal(r.body.googleReviewUrl, GOOGLE, "no review gating: unhappy guests can reach Google too");
    const row = (await withContext(SUPER, (tx) => tx.query("select * from feedback where order_id = $1", [o.id]))).rows[0];
    assert.deepEqual([row.alert, row.alert_status, row.ambience], [true, "open", null], "ambience is only for dine-in");
    for (let i = 0; i < 40 && !outbox.length; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(outbox.length, 1);
    const mail = outbox[0];
    assert.deepEqual([...mail.to].sort(), ["manager@spicegarden.test", "owner@spicegarden.test"]);
    assert.match(mail.subject, /^Low rating at Spice Garden Koramangala: Takeaway, order #\d+$/);
    assert.match(mail.text, /Food: ★★☆☆☆/);
    assert.match(mail.text, /Didn't like: Dal Makhani/);
    assert.match(mail.text, /"Cold dal"/);
    assert.match(mail.text, /\+91 98450 12345/);
    const emailed = (await withContext(SUPER, (tx) => tx.query("select alert_emailed_at from feedback where id = $1", [row.id]))).rows[0];
    assert.ok(emailed.alert_emailed_at);
  });

  it("records a tap on the Google link", async () => {
    assert.equal((await call(`/public/feedback/${dineIn.feedback_token}/google`, { method: "POST" })).status, 200);
    const row = (await withContext(SUPER, (tx) => tx.query("select google_clicked_at from feedback where order_id = $1", [dineIn.id]))).rows[0];
    assert.ok(row.google_clicked_at);
  });

  it("closes 7 days after the visit; refuses bad input and unknown links", async () => {
    const o = await paidOrder("takeaway", [["Butter Naan", 1]]);
    await withContext(SUPER, (tx) => tx.query("update orders set closed_at = now() - interval '8 days' where id = $1", [o.id]));
    assert.equal((await call(`/public/feedback/${o.feedback_token}`)).body.state, "expired");
    assert.equal((await call(`/public/feedback/${o.feedback_token}`, { method: "POST", body: { food: 5, service: 5 } })).status, 410);
    await withContext(SUPER, (tx) => tx.query("update orders set closed_at = now() where id = $1", [o.id]));
    assert.equal((await call(`/public/feedback/${o.feedback_token}`, { method: "POST", body: { food: 6, service: 5 } })).status, 400);
    assert.equal((await call(`/public/feedback/${o.feedback_token}`, { method: "POST", body: { food: 5, service: 5, phone: "call me" } })).status, 400);
    assert.equal((await call("/public/feedback/0123456789abcdef0123")).status, 404);
    assert.equal((await call("/public/feedback/not-a-token")).status, 404);
  });
});

describe("where guests are asked", () => {
  it("the table's QR page offers it right after paying, until rated or the table orders again", async () => {
    const o = await paidOrder("dine_in", [["Butter Naan", 1]]);
    let page = (await call(`/public/t/${table.qr_token}`)).body;
    assert.equal(page.feedback?.token, o.feedback_token);
    await call(`/public/feedback/${o.feedback_token}`, { method: "POST", body: { food: 4, service: 4, ambience: 4 } });
    page = (await call(`/public/t/${table.qr_token}`)).body;
    assert.equal(page.feedback, null, "already rated");

    const next = await paidOrder("dine_in", [["Butter Naan", 1]]);
    assert.equal((await call(`/public/t/${table.qr_token}`)).body.feedback?.token, next.feedback_token);
    await call("/orders", { method: "POST", token: owner, body: { outletId: kor, type: "dine_in", tableId: table.id, items: [{ itemId: dish["Masala Chaas"], qty: 1 }] } });
    assert.equal((await call(`/public/t/${table.qr_token}`)).body.feedback, null, "new guests at the table are not asked about the last ones");
  });

  it("the printed bill carries the link and a QR code; not when feedback is off", async () => {
    const pr = await call("/printers", { method: "POST", token: owner, body: { outletId: kor, name: "Bills", connection: "network", host: "10.0.0.9", printsBills: true } });
    assert.equal(pr.status, 201);
    const o = await call("/orders", { method: "POST", token: owner, body: { outletId: kor, type: "takeaway", items: [{ itemId: dish["Butter Naan"], qty: 1 }] } });
    await call(`/orders/${o.body.order.id}/bill`, { method: "POST", token: owner });
    const bill = (await withContext(SUPER, (tx) => tx.query("select data from print_jobs where ref_id = $1 and kind = 'bill'", [o.body.order.id]))).rows[0].data as Buffer;
    const text = bill.toString("latin1");
    assert.ok(text.includes(`/f/${o.body.order.feedback_token}`), "the link is printed");
    assert.match(text, /Scan to rate us/);
    assert.ok(bill.includes(Buffer.from([0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30])), "the QR code is printed");

    await call("/feedback/settings", { method: "PUT", token: owner, body: { outletId: kor, enabled: false, googleReviewUrl: GOOGLE } });
    const o2 = await call("/orders", { method: "POST", token: owner, body: { outletId: kor, type: "takeaway", items: [{ itemId: dish["Butter Naan"], qty: 1 }] } });
    await call(`/orders/${o2.body.order.id}/bill`, { method: "POST", token: owner });
    const bill2 = (await withContext(SUPER, (tx) => tx.query("select data from print_jobs where ref_id = $1 and kind = 'bill'", [o2.body.order.id]))).rows[0].data as Buffer;
    assert.ok(!bill2.toString("latin1").includes("/f/"), "feedback off: no link on the bill");
    assert.equal((await call(`/public/feedback/${o2.body.order.feedback_token}`)).status, 404);
    await call("/feedback/settings", { method: "PUT", token: owner, body: { outletId: kor, enabled: true, googleReviewUrl: GOOGLE } });
  });
});

describe("the dashboard", () => {
  it("summary: ratings, response rate, happy and low, by waiter and by dish", async () => {
    const r = await call(`/feedback/summary?outletId=${kor}&days=30`, { token: manager });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const s = r.body;
    assert.equal(s.responses, 3);
    assert.equal(s.low, 1);
    assert.equal(s.openAlerts, 1);
    assert.equal(s.happy, 1);
    assert.equal(s.googleClicks, 1);
    assert.equal(s.food, 3.67, "(5 + 2 + 4) / 3");
    assert.ok(s.paidOrders >= 4 && s.responseRate > 0);
    assert.equal(s.byWaiter[0].name, "Asha Rao", "dine-in orders taken by the owner");
    const naan = s.byDish.find((d: any) => d.name === "Butter Naan");
    const dal = s.byDish.find((d: any) => d.name === "Dal Makhani");
    assert.deepEqual([naan.liked, naan.disliked], [1, 0]);
    assert.deepEqual([dal.disliked, dal.food], [1, 2]);
    assert.ok(s.trend.length >= 1);
  });

  it("lists low ratings and open alerts; resolving needs a note and closes the alert", async () => {
    const open = (await call(`/feedback/list?outletId=${kor}&filter=open`, { token: manager })).body.feedback;
    assert.equal(open.length, 1);
    assert.deepEqual(open[0].disliked, ["Dal Makhani"]);
    assert.equal(open[0].guest_phone, "+91 98450 12345");
    // The badge counts every outlet the manager works at (demo data may add more): resolving takes one off.
    const before = (await call("/feedback/alerts/count", { token: manager })).body.open;
    assert.ok(before >= 1);
    assert.equal((await call(`/feedback/${open[0].id}/resolve`, { method: "POST", token: manager, body: { note: "" } })).status, 400);
    assert.equal((await call(`/feedback/${open[0].id}/resolve`, { method: "POST", token: manager, body: { note: "Called the guest, refunded the dal" } })).status, 200);
    assert.equal((await call(`/feedback/${open[0].id}/resolve`, { method: "POST", token: manager, body: { note: "again" } })).status, 409);
    assert.equal((await call("/feedback/alerts/count", { token: manager })).body.open, before - 1);
    const low = (await call(`/feedback/list?outletId=${kor}&filter=low`, { token: manager })).body.feedback;
    assert.equal(low[0].alert_status, "resolved");
    assert.equal(low[0].resolution_note, "Called the guest, refunded the dal");
  });

  it("settings: the Google link must be https", async () => {
    assert.equal((await call("/feedback/settings", { method: "PUT", token: owner, body: { outletId: kor, enabled: true, googleReviewUrl: "http://example.com" } })).status, 400);
    assert.equal((await call("/feedback/settings", { method: "PUT", token: owner, body: { outletId: kor, enabled: true, googleReviewUrl: "" } })).status, 200);
    assert.equal((await call(`/feedback/settings?outletId=${kor}`, { token: owner })).body.googleReviewUrl, null);
  });

  it("another restaurant sees none of it", async () => {
    assert.equal((await call(`/feedback/summary?outletId=${kor}`, { token: urban })).status, 403);
    const theirs = (await call("/feedback/list?filter=all", { token: urban })).body.feedback;
    assert.ok(!theirs.some((f: any) => f.outlet === "Spice Garden Koramangala"));
    const anyId = (await withContext(SUPER, (tx) => tx.query("select id from feedback where outlet_id = $1 limit 1", [kor]))).rows[0].id;
    assert.equal((await call(`/feedback/${anyId}/resolve`, { method: "POST", token: urban, body: { note: "not yours" } })).status, 404);
  });

  it("switching the plan feature off removes it everywhere", async () => {
    const o = await paidOrder("takeaway", [["Butter Naan", 1]]);
    assert.equal((await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { feedback: false } } })).status, 200);
    assert.equal((await call(`/public/feedback/${o.feedback_token}`)).status, 404);
    const fresh = (await login("owner@spicegarden.test", "Owner!2026", "sg883456")).token;
    assert.equal((await call(`/feedback/summary?outletId=${kor}`, { token: fresh })).status, 403);
    assert.equal((await call(`/public/t/${table.qr_token}`)).body.feedback, null);
    await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { feedback: null } } });
  });
});
