// Day close: business days, cash shifts, cash in/out, counting and closing a day, closed-day locking,
// reopening, permissions, plan switch and tenant isolation. Needs a migrated + seeded database.
// Works on the Koramangala outlet only and resets that outlet's orders and days before and after.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { ensureOpenDay } from "../src/lib/dayclose.ts";
import { capturePayment } from "../src/lib/payments.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let admin = "";
let owner = "";
let manager = "";
let urban = "";
let spiceId = "";
let outletId = "";
let managerId = "";
let item: { id: string; name: string };
let qrToken = "";

const SUPER = { tenantId: null, isSuperAdmin: true } as const;

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function login(email: string, password: string, tenantSlug: string) {
  const r = await call("/auth/login", { method: "POST", body: { email, password, tenantSlug } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { token: string; user: { id: string; tenantId: string } };
}

/** Removes everything the tests create at the Koramangala outlet, so runs start and end clean. */
async function resetOutlet() {
  await withContext(SUPER, async (tx) => {
    await tx.query("delete from orders where outlet_id = $1", [outletId]);
    await tx.query("delete from outlet_counters where outlet_id = $1", [outletId]);
    await tx.query("delete from business_days where outlet_id = $1", [outletId]);
  });
}

const dayRows = () => withContext(SUPER, async (tx) =>
  (await tx.query("select id, day::text as day, status from business_days where outlet_id = $1 order by day", [outletId])).rows);

/** A takeaway order with one item, billed. Returns its id and total. */
async function billedOrder(qty = 1) {
  const created = await call("/orders", { method: "POST", token: owner, body: { outletId, type: "takeaway", items: [{ itemId: item.id, qty }] } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const billed = await call(`/orders/${created.body.order.id}/bill`, { method: "POST", token: owner });
  assert.equal(billed.status, 200, JSON.stringify(billed.body));
  return { id: created.body.order.id as string, total: Number(billed.body.order.total) };
}

const pay = (orderId: string, method: "cash" | "upi" | "card", amount: number) =>
  call(`/orders/${orderId}/payments`, { method: "POST", token: owner, body: { method, amount } });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const current = () => call(`/day/current?outletId=${outletId}`, { token: owner });

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await call("/auth/platform/login", { method: "POST", body: { email: process.env.SEED_SUPERADMIN_EMAIL, password: process.env.SEED_SUPERADMIN_PASSWORD } })).body.token;
  const o = await login("owner@spicegarden.test", "Owner!2026", "sg883456");
  owner = o.token;
  spiceId = o.user.tenantId;
  const m = await login("manager@spicegarden.test", "Manager!2026", "sg883456");
  manager = m.token;
  managerId = m.user.id;
  urban = (await login("owner@urbanbites.test", "Owner!2026", "ub894210")).token;

  outletId = (await call("/outlets", { token: owner })).body.outlets.find((x: any) => x.code === "BLR-KOR").id;
  const menu = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
  // Dishes can be limited to serving hours; Butter Naan has none, so the tests do not depend on the time of day.
  item = menu.find((i: any) => i.name === "Butter Naan");
  assert.ok(item, "seeded Butter Naan");
  qrToken = (await call(`/tables?outletId=${outletId}`, { token: owner })).body.tables[0].qr_token;

  // The seeded manager works at Indiranagar only; give them this outlet for the permission tests.
  await withContext(SUPER, (tx) => tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3) on conflict do nothing", [spiceId, managerId, outletId]));
  await resetOutlet();
});

after(async () => {
  await resetOutlet();
  await withContext(SUPER, (tx) => tx.query("delete from user_outlets where user_id = $1 and outlet_id = $2", [managerId, outletId]));
  await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { day_close: null } } });
  await call("/day/settings", { method: "PUT", token: owner, body: { outletId, cashTolerance: 50 } });
  await call("/roles/manager", { method: "PUT", token: owner, body: { reset: true } });
  server.close();
  await pool.end();
});

describe("business day and cash shifts", () => {
  it("no day is open until the first order; the first order opens today's day", async () => {
    const before = await current();
    assert.equal(before.status, 200);
    assert.equal(before.body.day, null);

    await billedOrder();
    const after = await current();
    assert.equal(after.body.day.status, "open");
    const today = (await pool.query("select (now() at time zone 'Asia/Kolkata')::date::text as d")).rows[0].d;
    assert.equal(after.body.day.day, today);
    assert.equal((await dayRows()).length, 1);
  });

  it("order and invoice numbers follow the open business day", async () => {
    const { id } = await billedOrder();
    const detail = (await call(`/orders/${id}`, { token: owner })).body.order;
    const open = (await current()).body.day;
    const bd = await withContext(SUPER, async (tx) => (await tx.query("select business_day::text as d from orders where id = $1", [id])).rows[0].d);
    assert.equal(bd, open.day);
    assert.match(detail.invoice_no, new RegExp(`^BLR-KOR/${open.day.replaceAll("-", "").slice(2)}/\\d{4}$`));
  });

  it("only one shift runs at a time, and cash entries need a running shift", async () => {
    const noShift = await call("/day/cash-entries", { method: "POST", token: owner, body: { outletId, kind: "out", amount: 10, reason: "Too early" } });
    assert.equal(noShift.status, 409);

    const start = await call("/day/shifts", { method: "POST", token: owner, body: { outletId, cashierName: "Asha", openingFloat: 1000 } });
    assert.equal(start.status, 201, JSON.stringify(start.body));
    assert.equal((await call("/day/shifts", { method: "POST", token: owner, body: { outletId, openingFloat: 5 } })).status, 409);
    assert.equal((await current()).body.day.opening_float, "1000.00", "the first shift sets the day's float");

    const bad = await call("/day/cash-entries", { method: "POST", token: owner, body: { outletId, kind: "out", amount: -5, reason: "negative" } });
    assert.equal(bad.status, 400);
  });
});

describe("cash arithmetic, handover and closing", () => {
  let cashSales = 0;
  let upiSales = 0;
  let handoverCounted = 0;
  let cancelled = 0;

  it("expected cash is float + cash sales + cash in - cash out; UPI and card stay separate", async () => {
    const a = await billedOrder(2);
    assert.equal((await pay(a.id, "cash", a.total)).status, 200);
    const b = await billedOrder();
    assert.equal((await pay(b.id, "upi", b.total)).status, 200);
    cashSales += a.total;
    upiSales += b.total;

    assert.equal((await call("/day/cash-entries", { method: "POST", token: owner, body: { outletId, kind: "out", amount: 100, reason: "Supplies" } })).status, 201);
    assert.equal((await call("/day/cash-entries", { method: "POST", token: owner, body: { outletId, kind: "in", amount: 40, reason: "Change top-up" } })).status, 201);

    const cur = (await current()).body;
    assert.equal(cur.totals.byMethod.cash, cashSales + 0, "cash sales from this day's payments");
    assert.equal(cur.totals.byMethod.upi, upiSales);
    assert.equal(cur.totals.cashIn, 40);
    assert.equal(cur.totals.cashOut, 100);
    assert.equal(cur.totals.cashExpected, 1000 + cashSales + 40 - 100);
    assert.equal(cur.shiftExpected, 1000 + cashSales + 40 - 100);
  });

  it("over-tendered cash records only the amount due (change is not counted)", async () => {
    const c = await billedOrder();
    const paid = await pay(c.id, "cash", c.total + 200);
    assert.equal(paid.status, 200);
    assert.equal(paid.body.change, 200);
    cashSales += c.total;
    assert.equal((await current()).body.totals.byMethod.cash, cashSales);
  });

  it("handover records the shortage or excess and starts the next shift with the counted cash", async () => {
    const expected = 1000 + cashSales + 40 - 100;
    handoverCounted = expected + 20;
    const h = await call("/day/handover", { method: "POST", token: owner, body: { outletId, countedCash: handoverCounted, nextCashierName: "Ravi" } });
    assert.equal(h.status, 200, JSON.stringify(h.body));
    assert.equal(Number(h.body.ended.expected_cash), expected);
    assert.equal(Number(h.body.ended.difference), 20);
    assert.equal(h.body.ended.handed_over_to, "Ravi");
    assert.equal(Number(h.body.next.opening_float), handoverCounted);
    assert.equal(h.body.next.cashier_name, "Ravi");

    const cur = (await current()).body;
    assert.equal(cur.shift.cashier_name, "Ravi");
    assert.equal(cur.shiftExpected, handoverCounted, "the new shift expects exactly what was handed over");
  });

  it("a running bill blocks closing and is listed; settling it lets the day close", async () => {
    const open = await billedOrder();
    const blocked = await call("/day/close", { method: "POST", token: owner, body: { outletId, counted: { cash: 0 } } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "blocking_orders");
    const ids = blocked.body.blocking.map((b: any) => b.id);
    assert.ok(ids.includes(open.id));
    assert.equal(ids.length, 3, "the two bills from the first tests and this one");
    assert.equal((await current()).body.day.status, "open", "a refused close changes nothing");

    for (const id of ids) {
      const cancel = await call(`/orders/${id}/cancel`, { method: "POST", token: owner, body: { reason: "test" } });
      assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    }
    cancelled = ids.length;
  });

  it("closing records expected vs counted per method and freezes the day", async () => {
    const dayCashExpected = 1000 + cashSales + 40 - 100;
    const counted = dayCashExpected - 50;
    const closed = await call("/day/close", { method: "POST", token: owner, body: { outletId, counted: { cash: counted, upi: upiSales }, notes: "End of test day" } });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.day.status, "closed");
    assert.equal(Number(closed.body.day.cash_expected), dayCashExpected);
    assert.equal(Number(closed.body.day.cash_counted), counted);
    assert.equal(Number(closed.body.day.cash_difference), -50);
    assert.equal(closed.body.day.expected.upi, upiSales);
    assert.equal(closed.body.day.counted.upi, upiSales);

    const cur = await current();
    assert.equal(cur.body.day, null, "no open day remains");

    const report = await call(`/day/${closed.body.day.id}/report`, { token: owner });
    assert.equal(report.status, 200);
    assert.equal(report.body.frozen.expected.cash, cashSales);
    assert.equal(report.body.shifts.length, 2);
    assert.ok(report.body.shifts.every((s: any) => s.ended_at), "every shift ended at close");
    assert.equal(report.body.entries.length, 2);
    assert.equal(report.body.sales.orders, 3, "cancelled bills are not sales");
    assert.equal(report.body.sales.cancelled, cancelled);

    const history = await call(`/day?outletId=${outletId}`, { token: owner });
    assert.equal(history.body.days[0].status, "closed");
    assert.equal(Number(history.body.days[0].cash_difference), -50);
  });
});

describe("a closed day is locked", () => {
  let paidOrderId = "";

  before(async () => {
    paidOrderId = (await withContext(SUPER, async (tx) =>
      (await tx.query("select id from orders where outlet_id = $1 and status = 'paid' limit 1", [outletId])).rows[0])).id;
  });

  it("refuses new orders, items, bills, discounts, payments, cancels and QR orders", async () => {
    const attempts = [
      call("/orders", { method: "POST", token: owner, body: { outletId, type: "takeaway", items: [{ itemId: item.id, qty: 1 }] } }),
      call(`/orders/${paidOrderId}/items`, { method: "POST", token: owner, body: { items: [{ itemId: item.id, qty: 1 }] } }),
      call(`/orders/${paidOrderId}/bill`, { method: "POST", token: owner }),
      call(`/orders/${paidOrderId}/discount`, { method: "POST", token: owner, body: { pct: 10 } }),
      call(`/orders/${paidOrderId}/payments`, { method: "POST", token: owner, body: { method: "cash", amount: 10 } }),
      call(`/orders/${paidOrderId}/cancel`, { method: "POST", token: owner, body: { reason: "late" } }),
      call(`/public/t/${qrToken}/orders`, { method: "POST", body: { items: [{ itemId: item.id, qty: 1 }] } }),
    ];
    for (const r of await Promise.all(attempts)) {
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.match(r.body.error, /closed/i);
    }
  });

  it("a payment confirmed by Razorpay after the close is still recorded, and flagged", async () => {
    await withContext(SUPER, (tx) => tx.query(
      `insert into payments (tenant_id, outlet_id, order_id, method, amount, tip, status, provider_order_id, source)
       select tenant_id, outlet_id, id, 'online', 10, 0, 'pending', 'order_late_test', 'qr' from orders where id = $1`, [paidOrderId]));
    const result = await withContext({ tenantId: spiceId, isSuperAdmin: false }, (tx) => capturePayment(tx, "order_late_test", "pay_late_test", 1000));
    assert.equal(result.changed, true);
    const flagged = await withContext(SUPER, async (tx) =>
      (await tx.query("select count(*)::int as n from audit_logs where action = 'order.payment_after_day_close' and entity_id = $1", [paidOrderId])).rows[0].n);
    assert.equal(flagged, 1);
  });
});

describe("permissions", () => {
  let closedDayId = "";
  before(async () => { closedDayId = (await dayRows())[0].id; });

  it("a manager can run shifts but cannot reopen a day; only the owner can", async () => {
    const asManager = await call(`/day/${closedDayId}/reopen`, { method: "POST", token: manager, body: { reason: "manager tries" } });
    assert.equal(asManager.status, 403);
    assert.equal((await dayRows())[0].status, "closed");

    const needsReason = await call(`/day/${closedDayId}/reopen`, { method: "POST", token: owner, body: { reason: "x" } });
    assert.equal(needsReason.status, 400);

    const reopened = await call(`/day/${closedDayId}/reopen`, { method: "POST", token: owner, body: { reason: "cash recount" } });
    assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
    assert.equal(reopened.body.day.status, "open");
    assert.equal(reopened.body.day.reopened_count, 1);

    // The day is open again, so orders work and the manager can use the day screens.
    const fresh = await billedOrder();
    assert.equal((await pay(fresh.id, "cash", fresh.total)).status, 200);
    assert.equal((await call(`/day/current?outletId=${outletId}`, { token: manager })).status, 200);
    assert.equal((await call(`/day/${closedDayId}/reopen`, { method: "POST", token: owner, body: { reason: "already open" } })).status, 409);
  });

  it("a manager can close the day (day.close) and the reopen is audited with its reason", async () => {
    // The day was reopened in the test before: its last close's figures are out of date and are not listed.
    const reopened = (await call(`/day?outletId=${outletId}`, { token: owner })).body.days.find((d: { id: string }) => d.id === closedDayId);
    assert.equal(reopened.status, "open");
    assert.equal(reopened.cash_expected, null);
    assert.equal(reopened.cash_counted, null);
    assert.equal(reopened.cash_difference, null);
    const open = await billedOrder();
    assert.equal((await pay(open.id, "cash", open.total)).status, 200);
    const noNote = await call("/day/close", { method: "POST", token: manager, body: { outletId, counted: { cash: 5000 } } });
    assert.equal(noNote.status, 409, "a count far from the system needs a note");
    assert.equal(noNote.body.code, "variance_note_required");
    const closed = await call("/day/close", { method: "POST", token: manager, body: { outletId, counted: { cash: 5000 }, notes: "Counted twice, drawer was short" } });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    const logs = await withContext(SUPER, async (tx) =>
      (await tx.query("select action, meta from audit_logs where entity_id = $1 and action in ('day.reopen', 'day.close') order by id", [closedDayId])).rows);
    assert.deepEqual(logs.map((l) => l.action), ["day.close", "day.reopen", "day.close"]);
    assert.equal(logs[1].meta.reason, "cash recount");
  });

  it("only the latest closed day can be reopened", async () => {
    // An older closed day exists alongside the latest one.
    await withContext(SUPER, (tx) => tx.query(
      `insert into business_days (tenant_id, outlet_id, day, status, opened_at, closed_at)
       select tenant_id, outlet_id, day - 5, 'closed', now(), now() from business_days where id = $1`, [closedDayId]));
    const older = (await dayRows())[0];
    assert.equal(older.status, "closed");
    const r = await call(`/day/${older.id}/reopen`, { method: "POST", token: owner, body: { reason: "too old to reopen" } });
    assert.equal(r.status, 400);
  });
});

describe("midnight and the plan switch", () => {
  it("a day that stays open past midnight keeps taking orders on its own date", async () => {
    await resetOutlet();
    const yesterday = await withContext(SUPER, async (tx) => (await tx.query(
      `insert into business_days (tenant_id, outlet_id, day)
       select tenant_id, id, (now() at time zone timezone)::date - 1 from outlets where id = $1 returning day::text as day`, [outletId])).rows[0].day);
    const { id } = await billedOrder();
    const detail = await withContext(SUPER, async (tx) => (await tx.query("select business_day::text as d, invoice_no from orders where id = $1", [id])).rows[0]);
    assert.equal(detail.d, yesterday, "the order belongs to the still-open day, not the calendar date");
    assert.ok(detail.invoice_no.includes(yesterday.replaceAll("-", "").slice(2)));
    assert.equal((await dayRows()).length, 1, "no second day was opened");
  });

  it("switching day_close off removes the permissions and blocks the routes immediately", async () => {
    const off = await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { day_close: false } } });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    const me = await call("/auth/me", { token: owner });
    assert.ok(!me.body.user.permissions.some((p: string) => ["cash.manage", "day.close", "day.reopen"].includes(p)));
    const r = await current();
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "plan_limit");

    await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { day_close: null } } });
    assert.equal((await current()).status, 200, "back on once the switch returns to the plan");
  });
});

describe("safeguards: blind count, allowed difference, forgotten days, close vs new orders", () => {
  before(async () => {
    await resetOutlet();
    const o = await billedOrder();
    assert.equal((await pay(o.id, "cash", o.total)).status, 200);
    assert.equal((await call("/day/shifts", { method: "POST", token: owner, body: { outletId, cashierName: "Asha", openingFloat: 500 } })).status, 201);
  });

  it("the count is blind: people who cannot see reports never receive the expected cash", async () => {
    // A manager role without reports.view stands in for a counter cashier.
    const perms = ["outlets.view", "menu.view", "orders.take", "billing.collect", "cash.manage", "day.close"];
    assert.equal((await call("/roles/manager", { method: "PUT", token: owner, body: { permissions: perms } })).status, 200);
    try {
      const blind = (await call(`/day/current?outletId=${outletId}`, { token: manager })).body;
      assert.equal(blind.shiftExpected, null);
      assert.equal(blind.totals.cashExpected, null);
      assert.equal(blind.totals.byMethod.cash, null);
      assert.equal(typeof blind.totals.byMethod.upi, "number", "UPI and card totals stay visible for slip checks");

      const report = (await call(`/day/${blind.day.id}/report`, { token: manager })).body;
      assert.equal(report.totals.cashExpected, null, "the live report of an open day is blind too");
      assert.equal(report.totals.byMethod.cash, null);
      // Net sales minus the UPI, card and online totals would give the cash away, so sales money is hidden too.
      for (const k of ["gross_sales", "discounts", "service_charge", "tax", "round_off", "net_sales", "tips"]) {
        assert.equal(report.sales[k], null, `sales.${k} is hidden`);
      }
      assert.equal(typeof report.sales.orders, "number", "order counts stay visible");
      for (const t of report.byType) assert.equal(t.sales, null, "channel sales are hidden");
      const list = (await call(`/day?outletId=${outletId}`, { token: manager })).body.days;
      assert.equal(list.find((d: { status: string }) => d.status === "open").sales, null, "the day list hides the open day's sales");

      const full = (await call(`/day/current?outletId=${outletId}`, { token: owner })).body;
      assert.equal(typeof full.shiftExpected, "number", "the owner still sees it");
      const fullReport = (await call(`/day/${blind.day.id}/report`, { token: owner })).body;
      assert.ok(Number(fullReport.sales.net_sales) > 0, "the owner sees the open day's sales");
    } finally {
      await call("/roles/manager", { method: "PUT", token: owner, body: { reset: true } });
    }
  });

  it("the allowed difference is owner-only and a count outside it needs a note", async () => {
    assert.equal((await call("/day/settings", { method: "PUT", token: manager, body: { outletId, cashTolerance: 10 } })).status, 403);
    assert.equal((await call("/day/settings", { method: "PUT", token: owner, body: { outletId, cashTolerance: -1 } })).status, 400);
    assert.equal((await call("/day/settings", { method: "PUT", token: owner, body: { outletId, cashTolerance: 10 } })).status, 200);
    assert.equal((await call(`/day/settings?outletId=${outletId}`, { token: manager })).body.cashTolerance, 10);

    const expected = (await current()).body.shiftExpected as number;

    // Within the limit: no note needed.
    const within = await call("/day/handover", { method: "POST", token: owner, body: { outletId, countedCash: expected + 5, nextCashierName: "Ravi" } });
    assert.equal(within.status, 200, JSON.stringify(within.body));
    assert.equal(Number(within.body.ended.difference), 5);

    // Outside the limit: refused without a note, and nothing changes.
    const next = (await current()).body.shiftExpected as number;
    const refused = await call("/day/handover", { method: "POST", token: owner, body: { outletId, countedCash: next + 30, nextCashierName: "Meena" } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "variance_note_required");
    assert.ok(!/\d/.test(refused.body.error), "the message does not reveal an amount");
    assert.equal((await current()).body.shift.cashier_name, "Ravi", "the shift did not change");
    // Each refusal tells whether a guess was close, so it is logged and counted on the day-end report.
    const dayId = (await current()).body.day.id;
    const log = await withContext(SUPER, async (tx) =>
      (await tx.query("select meta from audit_logs where action = 'day.count_refused' and entity_id = $1", [dayId])).rows);
    assert.equal(log.length, 1);
    assert.equal(log[0].meta.stage, "handover");
    assert.equal(Number(log[0].meta.counted), next + 30);
    assert.equal((await call(`/day/${dayId}/report`, { token: owner })).body.refusedCounts, 1);
    const accepted = await call("/day/handover", { method: "POST", token: owner, body: { outletId, countedCash: next + 30, nextCashierName: "Meena", notes: "Customer paid cash, change was short" } });
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  });

  it("closing outside the limit needs a note; the limit in force at close is kept on the day", async () => {
    const dayId = (await current()).body.day.id;
    const expected = (await current()).body.shiftExpected as number;
    const refused = await call("/day/close", { method: "POST", token: owner, body: { outletId, counted: { cash: expected - 200 } } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "variance_note_required");
    assert.equal((await current()).body.day.id, dayId, "still open");
    assert.equal((await current()).body.shift.ended_at, null, "a refused close leaves the running shift alone");
    assert.equal((await call(`/day/${dayId}/report`, { token: owner })).body.refusedCounts, 2, "the refused close is counted too");

    const closed = await call("/day/close", { method: "POST", token: owner, body: { outletId, counted: { cash: expected - 200 }, notes: "Cash taken for the supplier" } });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(Number(closed.body.day.cash_tolerance), 10);

    // Changing the setting later does not rewrite history.
    assert.equal((await call("/day/settings", { method: "PUT", token: owner, body: { outletId, cashTolerance: 5000 } })).status, 200);
    const history = (await call(`/day?outletId=${outletId}`, { token: owner })).body.days[0];
    assert.equal(Number(history.cash_tolerance), 10);
    assert.ok(Math.abs(Number(history.cash_difference)) > Number(history.cash_tolerance), "flagged as outside the limit that applied");
    const logged = await withContext(SUPER, async (tx) => (await tx.query("select meta from audit_logs where action = 'day.close' and entity_id = $1", [dayId])).rows[0].meta);
    assert.equal(logged.outsideTolerance, true);
  });

  it("a day left open from earlier is flagged as stale", async () => {
    await resetOutlet();
    await billedOrder();
    assert.equal((await current()).body.staleDays, 0);
    await withContext(SUPER, (tx) => tx.query("update business_days set day = day - 3 where outlet_id = $1 and status = 'open'", [outletId]));
    assert.equal((await current()).body.staleDays, 3);
    const history = (await call(`/day?outletId=${outletId}`, { token: owner })).body.days[0];
    assert.equal(history.stale_days, 3);
  });

  it("closing waits for an order that is still being created, so no order lands on a day that just closed", async () => {
    await resetOutlet();
    const o = await billedOrder();
    assert.equal((await pay(o.id, "cash", o.total)).status, 200);
    await call("/day/settings", { method: "PUT", token: owner, body: { outletId, cashTolerance: 100000 } });

    let closeStatus = 0;
    let closing: Promise<unknown> = Promise.resolve();
    await withContext({ tenantId: spiceId, isSuperAdmin: false }, async (tx) => {
      await ensureOpenDay(tx, outletId); // what creating an order does first: it share-locks the open day
      closing = call("/day/close", { method: "POST", token: owner, body: { outletId, counted: { cash: 0 }, notes: "race test" } }).then((r) => { closeStatus = r.status; });
      await sleep(500);
      assert.equal(closeStatus, 0, "the close is still waiting while an order is in flight");
    });
    await closing;
    assert.equal(closeStatus, 200, "the close finishes once the in-flight order is done");

    // And an order that arrives after the close is refused, not slipped onto the closed day.
    const late = await call("/orders", { method: "POST", token: owner, body: { outletId, type: "takeaway", items: [{ itemId: item.id, qty: 1 }] } });
    assert.equal(late.status, 409);
  });
});

describe("tenant isolation", () => {
  it("another restaurant cannot see or change this outlet's days", async () => {
    const dayId = (await dayRows())[0].id;
    assert.equal((await call(`/day/current?outletId=${outletId}`, { token: urban })).status, 403);
    assert.equal((await call(`/day?outletId=${outletId}`, { token: urban })).status, 403);
    assert.equal((await call(`/day/${dayId}/report`, { token: urban })).status, 404, "row-level security hides the day");
    assert.equal((await call(`/day/${dayId}/reopen`, { method: "POST", token: urban, body: { reason: "not yours" } })).status, 404);

    const urbanId = await withContext(SUPER, async (tx) => (await tx.query("select id from tenants where slug = 'ub894210'")).rows[0].id);
    const seen = await withContext({ tenantId: urbanId, isSuperAdmin: false }, async (tx) => ({
      days: (await tx.query("select count(*)::int as n from business_days")).rows[0].n,
      shifts: (await tx.query("select count(*)::int as n from cash_shifts")).rows[0].n,
      entries: (await tx.query("select count(*)::int as n from cash_entries")).rows[0].n,
    }));
    assert.deepEqual(seen, { days: 0, shifts: 0, entries: 0 });
  });
});
