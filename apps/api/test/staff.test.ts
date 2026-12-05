// Staff management: the staff clock (PIN, outlet, lockout), roster rules, attendance with lateness, no-shows and
// overtime, leave, tip pooling (exact shares, locked periods), performance, payroll (incl. CSV), settings,
// permissions, the plan switch and tenant isolation. Works at the Koramangala outlet with its own test staff.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { pinLookup } from "../src/lib/security.ts";
import { shareTips, splitOvertime } from "../src/lib/staff.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let manager = "";
let managerId = "";
let urban = "";
let admin = "";
let spiceId = "";
let kor = "";
let ind = "";
let counter = "";
let deviceId = "";
const SUPER = { tenantId: null, isSuperAdmin: true } as const;
const people: Record<string, { id: string; pin: string }> = {};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ist = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const today = ist(new Date());
const daysAgo = (n: number) => ist(new Date(Date.now() - n * 86400000));
/** Monday of the week containing a date. */
const monday = (iso: string) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, headers: res.headers, body: (type.includes("json") ? await res.json() : await res.text()) as any };
}
const login = async (email: string, password: string, tenantSlug: string) =>
  (await call("/auth/login", { method: "POST", body: { email, password, tenantSlug } })).body as { token: string; user: { id: string; tenantId: string } };

async function cleanup() {
  await withContext(SUPER, async (tx) => {
    await tx.query("delete from users where tenant_id = $1 and (name like 'Test %' or name like '=HYPERLINK%')", [spiceId]);
    await tx.query("delete from orders where outlet_id = $1", [kor]);
    await tx.query("delete from outlet_counters where outlet_id = $1", [kor]);
    await tx.query("delete from business_days where outlet_id = $1", [kor]);
    await tx.query("delete from shifts where outlet_id = $1", [kor]);
    await tx.query("delete from time_entries where outlet_id = $1", [kor]);
    await tx.query("delete from tip_pools where outlet_id = $1", [kor]);
    await tx.query("delete from staff_settings where tenant_id = $1", [spiceId]);
    await tx.query("delete from desktop_devices where label = 'staff-test-counter'");
  });
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const o = await login("owner@spicegarden.test", "Owner!2026", "sg883456");
  owner = o.token; spiceId = o.user.tenantId;
  urban = (await login("owner@urbanbites.test", "Owner!2026", "ub894210")).token;
  admin = (await call("/auth/platform/login", { method: "POST", body: { email: process.env.SEED_SUPERADMIN_EMAIL, password: process.env.SEED_SUPERADMIN_PASSWORD } })).body.token;
  const outlets = (await call("/outlets", { token: owner })).body.outlets;
  kor = outlets.find((x: any) => x.code === "BLR-KOR").id;
  ind = outlets.find((x: any) => x.code === "BLR-IND").id;
  await cleanup();
  // Test staff at Koramangala (and one at Indiranagar only).
  await withContext(SUPER, async (tx) => {
    for (const [key, role, pin, outlet, code] of [["waiter", "waiter", "48101", kor, "882901"], ["cashier", "cashier", "48102", kor, null], ["kitchen", "kitchen", "48103", kor, null], ["elsewhere", "waiter", "48104", ind, "881901"]] as const) {
      const u = (await tx.query(
        "insert into users (tenant_id, name, role, pin_lookup, staff_code) values ($1, $2, $3, $4, $5) returning id",
        [spiceId, `Test ${key}`, role, pinLookup(spiceId, pin), code],
      )).rows[0];
      await tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3)", [spiceId, u.id, outlet]);
      people[key] = { id: u.id, pin };
    }
  });
  const m = await login("manager@spicegarden.test", "Manager!2026", "sg883456");
  managerId = m.user.id;
  await withContext(SUPER, (tx) => tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3) on conflict do nothing", [spiceId, managerId, kor]));
  manager = (await login("manager@spicegarden.test", "Manager!2026", "sg883456")).token;
  // The Koramangala counter computer, signed in with its counter PIN.
  const code = randomBytes(4).toString("hex").toUpperCase().replace(/[01IOL]/g, "A");
  const setup = `${code.slice(0, 4)}-${code.slice(4)}`;
  await withContext(SUPER, (tx) => tx.query(
    `insert into desktop_devices (tenant_id, outlet_id, label, setup_code_hash, setup_expires_at) values ($1, $2, 'staff-test-counter', $3, now() + interval '1 hour')`,
    [spiceId, kor, sha(setup)]));
  const act = await call("/devices/activate", { method: "POST", body: { code: setup, label: "staff-test-counter" } });
  deviceId = (await withContext(SUPER, (tx) => tx.query("select id from desktop_devices where token_hash = $1", [sha(act.body.deviceToken)]))).rows[0].id;
  counter = (await call("/auth/pin-login", { method: "POST", body: { device: "desktop", tenantSlug: "SG883456", pin: "6666", deviceToken: act.body.deviceToken } })).body.token;
  assert.ok(counter && deviceId);
});

after(async () => {
  await cleanup();
  await withContext(SUPER, (tx) => tx.query("delete from user_outlets where user_id = $1 and outlet_id = $2", [managerId, kor]));
  await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { staff: null } } });
  server.close();
  await pool.end();
});

describe("calculations", () => {
  it("tip shares add up to the pool exactly, by hours x role weight", () => {
    const s = shareTips(100, [
      { userId: "a", name: "A", role: "waiter", hours: 1 }, { userId: "b", name: "B", role: "waiter", hours: 1 }, { userId: "c", name: "C", role: "waiter", hours: 1 },
    ], { waiter: 1 });
    assert.deepEqual(s.map((x) => x.amount).sort(), [33.33, 33.33, 33.34]);
    const w = shareTips(100, [{ userId: "a", name: "A", role: "waiter", hours: 6 }, { userId: "b", name: "B", role: "cashier", hours: 4 }, { userId: "c", name: "C", role: "manager", hours: 8 }],
      { waiter: 1, cashier: 0.5, manager: 0 });
    assert.deepEqual(w.map((x) => [x.userId, x.amount]), [["a", 75], ["b", 25]], "6 points to 2; a manager with weight 0 gets nothing");
  });

  it("overtime is each day's hours past the threshold", () => {
    const t = splitOvertime([{ userId: "a", day: "2026-01-01", hours: 11 }, { userId: "a", day: "2026-01-02", hours: 7 }], 9);
    assert.deepEqual(t.get("a"), { days: 2, hours: 18, regular: 16, overtime: 2 });
  });
});

describe("the staff clock on the counter", () => {
  const clock = (body: object, token = counter) => call("/staff/clock", { method: "POST", token, body: { outletId: kor, ...body } });

  it("identifies a person by their PIN, only if they work at this outlet", async () => {
    const r = await call("/staff/clock/identify", { method: "POST", token: counter, body: { outletId: kor, pin: people.waiter.pin } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.person.name, "Test waiter");
    assert.equal(r.body.open, null);
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: counter, body: { outletId: kor, pin: "99999" } })).status, 422, "a wrong PIN, not a signed-out counter");
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: counter, body: { outletId: kor, pin: people.elsewhere.pin } })).status, 422, "works at Indiranagar");
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: counter, body: { outletId: kor, pin: "6666" } })).status, 422, "the counter's own PIN is not a person");
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: counter, body: { outletId: ind, pin: people.elsewhere.pin } })).status, 403, "this counter is Koramangala's");
  });

  it("clocks in and out, once each", async () => {
    const i = await clock({ pin: people.waiter.pin, action: "in" });
    assert.equal(i.status, 200, JSON.stringify(i.body));
    assert.ok(i.body.open?.clock_in);
    assert.equal((await clock({ pin: people.waiter.pin, action: "in" })).status, 409);
    const o = await clock({ pin: people.waiter.pin, action: "out" });
    assert.equal(o.status, 200);
    assert.equal(o.body.open, null);
    assert.equal((await clock({ pin: people.waiter.pin, action: "out" })).status, 409);
    const log = (await withContext(SUPER, (tx) => tx.query("select action from audit_logs where action like 'staff.clock_%' and entity_id in (select id::text from time_entries where user_id = $1) order by created_at", [people.waiter.id]))).rows;
    assert.deepEqual(log.map((l) => l.action), ["staff.clock_in", "staff.clock_out"]);
  });

  it("asks for leave, and can cancel it while it is waiting", async () => {
    const day = addDays(today, 20);
    const r = await call("/staff/clock/leave", { method: "POST", token: counter, body: { outletId: kor, pin: people.cashier.pin, kind: "casual", fromDay: day, toDay: addDays(day, 1), reason: "Family function" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.leave[0].status, "pending");
    assert.equal((await call("/staff/clock/leave", { method: "POST", token: counter, body: { outletId: kor, pin: people.cashier.pin, kind: "sick", fromDay: addDays(day, 1), toDay: addDays(day, 1) } })).status, 409, "overlaps");
    assert.equal((await call("/staff/clock/leave", { method: "POST", token: counter, body: { outletId: kor, pin: people.cashier.pin, kind: "sick", fromDay: day, toDay: addDays(day, 1), halfDay: true } })).status, 400);
    const cancel = await call(`/staff/clock/leave/${r.body.leave[0].id}/cancel`, { method: "POST", token: counter, body: { outletId: kor, pin: people.cashier.pin } });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.leave[0].status, "cancelled");
    assert.equal((await call(`/staff/clock/leave/${r.body.leave[0].id}/cancel`, { method: "POST", token: counter, body: { outletId: kor, pin: people.waiter.pin } })).status, 409, "not someone else's");
  });

  it("the counter account can use the clock but not manage staff", async () => {
    assert.equal((await call(`/staff/people?outletId=${kor}`, { token: counter })).status, 403);
    assert.equal((await call(`/staff/attendance?outletId=${kor}&from=${today}&to=${today}`, { token: counter })).status, 403);
  });
});

describe("roster", () => {
  const week = monday(addDays(today, 7));
  const put = (body: object) => call("/staff/roster/shift", { method: "PUT", token: manager, body: { outletId: kor, ...body } });

  it("plans shifts, refusing overlaps (including past midnight) and approved leave", async () => {
    const a = await put({ userId: people.waiter.id, day: week, starts: "22:00", ends: "06:00", note: "Late close" });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal((await put({ userId: people.waiter.id, day: addDays(week, 1), starts: "05:00", ends: "09:00" })).status, 409, "the night shift runs until 06:00");
    assert.equal((await put({ userId: people.waiter.id, day: addDays(week, 1), starts: "10:00", ends: "18:00" })).status, 200);
    assert.equal((await put({ userId: people.waiter.id, day: week, starts: "18:00", ends: "23:00" })).status, 409);
    assert.equal((await put({ userId: people.elsewhere.id, day: week, starts: "10:00", ends: "18:00" })).status, 400, "doesn't work here");

    const leave = await call("/staff/leave", { method: "POST", token: manager, body: { userId: people.cashier.id, kind: "sick", fromDay: addDays(week, 2), toDay: addDays(week, 2) } });
    assert.equal(leave.status, 201);
    assert.equal(leave.body.leave.status, "approved", "a manager's entry is approved straight away");
    assert.equal((await put({ userId: people.cashier.id, day: addDays(week, 2), starts: "10:00", ends: "18:00" })).status, 409);
    assert.equal((await put({ userId: people.cashier.id, day: addDays(week, 3), starts: "10:00", ends: "18:00" })).status, 200);

    const r = await call(`/staff/roster?outletId=${kor}&week=${week}`, { token: manager });
    assert.equal(r.body.shifts.length, 3);
    assert.ok(r.body.leave.some((l: any) => l.user_id === people.cashier.id && l.status === "approved"));
    assert.ok(r.body.people.some((p: any) => p.name === "Test kitchen"));
    assert.ok(!r.body.people.some((p: any) => p.name === "Test elsewhere"));
  });

  it("copies a week, skipping shifts that would clash", async () => {
    const next = addDays(week, 7);
    await put({ userId: people.waiter.id, day: addDays(next, 1), starts: "12:00", ends: "20:00" }); // clashes with the copied Tuesday shift
    const r = await call("/staff/roster/copy", { method: "POST", token: manager, body: { outletId: kor, fromWeek: week, toWeek: next } });
    assert.equal(r.status, 200);
    assert.equal(r.body.copied, 2);
    assert.deepEqual(r.body.skipped, [`Test waiter ${addDays(next, 1)}`]);
  });
});

describe("attendance", () => {
  const yesterday = daysAgo(1);
  const at = (d: string, t: string) => `${d}T${t}:00+05:30`;

  it("manual entries need a note; overlaps are refused", async () => {
    await call("/staff/roster/shift", { method: "PUT", token: manager, body: { outletId: kor, userId: people.cashier.id, day: yesterday, starts: "10:00", ends: "20:00" } });
    const add = await call("/staff/attendance", { method: "POST", token: manager, body: { outletId: kor, userId: people.cashier.id, clockIn: at(yesterday, "10:25"), clockOut: at(yesterday, "21:30"), note: "Forgot to clock in" } });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    assert.equal((await call("/staff/attendance", { method: "POST", token: manager, body: { outletId: kor, userId: people.cashier.id, clockIn: at(yesterday, "20:00"), clockOut: at(yesterday, "22:00"), note: "Overlap" } })).status, 409);
    assert.equal((await call("/staff/attendance", { method: "POST", token: manager, body: { outletId: kor, userId: people.cashier.id, clockIn: at(yesterday, "23:00"), clockOut: at(yesterday, "23:30"), note: "" } })).status, 400);
    assert.equal((await call("/staff/attendance", { method: "POST", token: manager, body: { outletId: kor, userId: people.cashier.id, clockIn: at(addDays(today, 2), "10:00"), clockOut: null, note: "Future" } })).status, 400);
  });

  it("shows hours, lateness against the roster, overtime, and rostered no-shows", async () => {
    // A rostered kitchen shift two days ago that nobody clocked in for.
    await call("/staff/roster/shift", { method: "PUT", token: manager, body: { outletId: kor, userId: people.kitchen.id, day: daysAgo(2), starts: "09:00", ends: "17:00" } });
    const r = await call(`/staff/attendance?outletId=${kor}&from=${daysAgo(7)}&to=${today}`, { token: manager });
    assert.equal(r.status, 200);
    const e = r.body.entries.find((x: any) => x.user_id === people.cashier.id);
    assert.equal(e.hours, 11.08);
    assert.equal(e.shift_starts, "10:00");
    assert.equal(e.late_minutes, 25);
    assert.equal(e.late, true);
    const p = r.body.byPerson.find((x: any) => x.userId === people.cashier.id);
    assert.deepEqual([p.regular, p.overtime, p.late], [9, 2.08, 1]);
    assert.ok(r.body.noShows.some((n: any) => n.user_id === people.kitchen.id && n.day === daysAgo(2)));
  });

  it("corrections are noted and logged with the old times", async () => {
    const e = (await call(`/staff/attendance?outletId=${kor}&from=${daysAgo(1)}&to=${daysAgo(1)}`, { token: manager })).body.entries[0];
    const r = await call(`/staff/attendance/${e.id}`, { method: "PATCH", token: manager, body: { clockIn: at(yesterday, "10:00"), clockOut: at(yesterday, "19:00"), note: "Clocked in on arrival, card shows 10:00" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const log = (await withContext(SUPER, (tx) => tx.query("select meta from audit_logs where action = 'staff.time_edit' and entity_id = $1", [e.id]))).rows[0].meta;
    assert.ok(log.before.clockIn && log.after.clockIn === at(yesterday, "10:00"));
    assert.equal((await call(`/staff/attendance/${e.id}`, { method: "PATCH", token: manager, body: { clockIn: at(yesterday, "10:00"), clockOut: at(yesterday, "19:00"), note: "" } })).status, 400);
  });
});

describe("leave approvals", () => {
  it("managers approve or reject (with a reason), never their own", async () => {
    const day = addDays(today, 30);
    await call("/staff/clock/leave", { method: "POST", token: counter, body: { outletId: kor, pin: people.waiter.pin, kind: "earned", fromDay: day, toDay: addDays(day, 2) } });
    const list = (await call(`/staff/leave?outletId=${kor}&status=pending`, { token: manager })).body.leave;
    const req = list.find((l: any) => l.user_id === people.waiter.id);
    assert.equal(req.days, 3);
    assert.equal((await call(`/staff/leave/${req.id}/decide`, { method: "POST", token: manager, body: { status: "rejected" } })).status, 400, "needs a reason");
    assert.equal((await call(`/staff/leave/${req.id}/decide`, { method: "POST", token: manager, body: { status: "approved" } })).status, 200);
    assert.equal((await call(`/staff/leave/${req.id}/decide`, { method: "POST", token: manager, body: { status: "rejected", note: "x" } })).status, 409);
    // The manager's own leave needs someone else.
    await withContext(SUPER, (tx) => tx.query("insert into leave_requests (tenant_id, user_id, kind, from_day, to_day) values ($1, $2, 'casual', $3, $3)", [spiceId, managerId, addDays(today, 40)]));
    const own = (await call(`/staff/leave?outletId=${kor}&status=pending`, { token: manager })).body.leave.find((l: any) => l.user_id === managerId);
    assert.equal((await call(`/staff/leave/${own.id}/decide`, { method: "POST", token: manager, body: { status: "approved" } })).status, 403);
    assert.equal((await call(`/staff/leave/${own.id}/decide`, { method: "POST", token: owner, body: { status: "approved" } })).status, 200);
  });
});

describe("tips", () => {
  it("shares today's tips by weighted hours; finalised periods are locked and feed payroll", async () => {
    // Today: the waiter worked 6 hours, the cashier 4, the kitchen 2 (kitchen weight set to 0 for this test).
    await call("/staff/settings", { method: "PUT", token: owner, body: { overtimeAfterHours: 9, overtimeMultiplier: 2, tipWeights: { waiter: 1, cashier: 0.5, kitchen: 0, manager: 0 } } });
    const start = Date.now() - 7 * 3600 * 1000;
    for (const [who, h] of [["waiter", 6], ["cashier", 4], ["kitchen", 2]] as const) {
      const r = await call("/staff/attendance", { method: "POST", token: manager, body: { outletId: kor, userId: people[who].id, clockIn: new Date(start).toISOString(), clockOut: new Date(start + h * 3600 * 1000).toISOString(), note: "Test shift" } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
    }
    // ₹100 of tips on today's paid orders.
    const menu = (await call(`/menu?outletId=${kor}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
    const naan = menu.find((i: any) => i.name === "Butter Naan").id;
    for (const tip of [60, 40]) {
      const o = await call("/orders", { method: "POST", token: owner, body: { outletId: kor, type: "takeaway", items: [{ itemId: naan, qty: 1 }] } });
      const b = await call(`/orders/${o.body.order.id}/bill`, { method: "POST", token: owner });
      assert.equal((await call(`/orders/${o.body.order.id}/payments`, { method: "POST", token: owner, body: { method: "cash", amount: Number(b.body.order.total), tip } })).status, 200);
    }
    const p = await call(`/staff/tips/preview?outletId=${kor}&from=${today}&to=${today}`, { token: manager });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(p.body.total, 100);
    assert.deepEqual(p.body.shares.map((s: any) => [s.name, s.hours, s.amount]), [["Test waiter", 6, 75], ["Test cashier", 4, 25]]);
    assert.deepEqual(p.body.excluded.map((e: any) => e.name), ["Test kitchen"]);

    const f = await call("/staff/tips/finalize", { method: "POST", token: manager, body: { outletId: kor, from: today, to: today } });
    assert.equal(f.status, 201, JSON.stringify(f.body));
    assert.equal((await call("/staff/tips/finalize", { method: "POST", token: manager, body: { outletId: kor, from: daysAgo(3), to: today } })).status, 409, "overlaps a finalised period");
    const pools = (await call(`/staff/tips/pools?outletId=${kor}`, { token: manager })).body.pools;
    assert.equal(Number(pools[0].total), 100);

    const pay = (await call(`/staff/payroll?outletId=${kor}&from=${today}&to=${today}`, { token: manager })).body.rows;
    assert.equal(pay.find((r: any) => r.name === "Test waiter").tips, 75);

    assert.equal((await call(`/staff/tips/pools/${f.body.pool.id}`, { method: "DELETE", token: manager })).status, 200);
    assert.equal((await call(`/staff/payroll?outletId=${kor}&from=${today}&to=${today}`, { token: manager })).body.rows.find((r: any) => r.name === "Test waiter").tips, 0, "undone");
    await call("/staff/tips/finalize", { method: "POST", token: manager, body: { outletId: kor, from: today, to: today } });
  });
});

describe("performance and payroll", () => {
  it("per person: orders and sales, voids, discounts, hours and sales per hour", async () => {
    // The waiter takes an order on the waiter app; the manager voids a dish on it and discounts it.
    const w = await call("/auth/pin-login", { method: "POST", body: { device: "mobile", staffCode: "882901", pin: people.waiter.pin } });
    assert.equal(w.status, 200, JSON.stringify(w.body));
    const menu = (await call(`/menu?outletId=${kor}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
    const id = (n: string) => menu.find((i: any) => i.name === n).id;
    const table = (await call(`/tables?outletId=${kor}`, { token: owner })).body.tables[2];
    const o = await call("/orders", { method: "POST", token: w.body.token, body: { outletId: kor, type: "dine_in", tableId: table.id, guests: 2, items: [{ itemId: id("Butter Naan"), qty: 2 }, { itemId: id("Dal Makhani"), qty: 1 }] } });
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const dal = o.body.order.items.find((i: any) => i.name === "Dal Makhani");
    await call(`/orders/${o.body.order.id}/items/${dal.id}/void`, { method: "POST", token: manager, body: { reason: "Guest changed mind" } });
    await call(`/orders/${o.body.order.id}/discount`, { method: "POST", token: manager, body: { pct: 10, reason: "Regular" } });
    const b = await call(`/orders/${o.body.order.id}/bill`, { method: "POST", token: owner });
    await call(`/orders/${o.body.order.id}/payments`, { method: "POST", token: owner, body: { method: "upi", amount: Number(b.body.order.total) } });

    const r = await call(`/staff/performance?outletId=${kor}&from=${daysAgo(7)}&to=${today}`, { token: manager });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const waiter = r.body.people.find((p: any) => p.name === "Test waiter");
    assert.equal(waiter.orders, 1);
    assert.equal(waiter.sales, Number(b.body.order.total));
    assert.equal(waiter.hours, 6);
    assert.equal(waiter.salesPerHour, Math.round((Number(b.body.order.total) / 6) * 100) / 100);
    const mgr = r.body.people.find((p: any) => p.id === managerId);
    assert.deepEqual([mgr.voids, mgr.discounts], [1, 1]);
    assert.equal(mgr.discountAmount, Number(b.body.order.discount), "the discount the manager gave");
    assert.equal(waiter.discounts, 0, "the waiter took the order but didn't discount it");
  });

  it("payroll: regular and overtime pay at the hourly rate, leave days, and a safe CSV", async () => {
    assert.equal((await call(`/staff/people/${people.cashier.id}/rate`, { method: "PUT", token: manager, body: { hourlyRate: 100 } })).status, 200);
    // A name that is a spreadsheet formula must arrive in the CSV as plain text.
    await withContext(SUPER, (tx) => tx.query(`update users set name = '=HYPERLINK("http://evil.test","Test")' where id = $1`, [people.cashier.id]));
    const r = await call(`/staff/payroll?outletId=${kor}&from=${daysAgo(7)}&to=${addDays(today, 7)}`, { token: manager });
    const c = r.body.rows.find((x: any) => x.userId === people.cashier.id);
    // Yesterday 9h (corrected to 10:00–19:00) + today 4h = 13h, no overtime at 9h/day.
    assert.deepEqual([c.daysWorked, c.hours, c.regularHours, c.overtimeHours], [2, 13, 13, 0]);
    assert.deepEqual([c.regularPay, c.overtimePay, c.tips], [1300, 0, 25]);
    assert.equal(c.total, 1325);
    assert.equal(c.paidLeaveDays, 1, "the approved sick day in the roster test");
    const csv = await call(`/staff/payroll?outletId=${kor}&from=${daysAgo(7)}&to=${addDays(today, 7)}&format=csv`, { token: manager });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
    assert.match(csv.body, /Overtime hours \(after 9h\/day\)/);
    const line = csv.body.split("\r\n").find((l: string) => l.includes("HYPERLINK"));
    assert.ok(line.startsWith(`"'=HYPERLINK(""http://evil.test"",""Test"")"`), `escaped as text and quoted: ${line}`);
    assert.ok(!csv.body.split("\r\n").some((l: string) => /^=|,=/.test(l)), "no cell starts with =");
  });

  it("overtime past the daily threshold is paid at the multiplier", async () => {
    await call("/staff/settings", { method: "PUT", token: owner, body: { overtimeAfterHours: 8, overtimeMultiplier: 2, tipWeights: { waiter: 1, cashier: 0.5, kitchen: 0, manager: 0 } } });
    const c = (await call(`/staff/payroll?outletId=${kor}&from=${daysAgo(1)}&to=${daysAgo(1)}`, { token: manager })).body.rows.find((x: any) => x.userId === people.cashier.id);
    assert.deepEqual([c.regularHours, c.overtimeHours, c.regularPay, c.overtimePay], [8, 1, 800, 200]);
  });
});

describe("permissions", () => {
  it("settings are the owner's; other restaurants see nothing; the plan switch removes it", async () => {
    assert.equal((await call("/staff/settings", { method: "PUT", token: manager, body: { overtimeAfterHours: 9, overtimeMultiplier: 2, tipWeights: { waiter: 1, cashier: 1, kitchen: 1, manager: 1 } } })).status, 403);
    assert.equal((await call(`/staff/people?outletId=${kor}`, { token: urban })).status, 403);
    assert.equal((await call(`/staff/people/${people.waiter.id}/rate`, { method: "PUT", token: urban, body: { hourlyRate: 1 } })).status, 404);
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: urban, body: { outletId: kor, pin: people.waiter.pin } })).status, 403);
    await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { staff: false } } });
    const fresh = (await login("owner@spicegarden.test", "Owner!2026", "sg883456")).token;
    assert.equal((await call(`/staff/people?outletId=${kor}`, { token: fresh })).status, 403);
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: fresh, body: { outletId: kor, pin: people.waiter.pin } })).status, 403);
    await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: admin, body: { features: { staff: null } } });
  });

  it("8 wrong PINs lock the clock on that counter for 15 minutes", async () => {
    for (let i = 0; i < 8; i++) await call("/staff/clock/identify", { method: "POST", token: counter, body: { outletId: kor, pin: "11119" } });
    const r = await call("/staff/clock/identify", { method: "POST", token: counter, body: { outletId: kor, pin: people.waiter.pin } });
    assert.equal(r.status, 429);
    assert.match(r.body.error, /Too many wrong PINs/);
    // The counter itself stays signed in.
    assert.equal((await call(`/orders/floor?outletId=${kor}`, { token: counter })).status, 200);
  });
});
