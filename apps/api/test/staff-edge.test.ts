// Staff management edge cases: simultaneous clock-ins, night shifts across midnight and month ends, half-day and
// cross-month leave, deactivated and moved staff, tip shares under many random splits, and a manager of another
// outlet. Works at the Koramangala outlet with its own test staff, removed afterwards.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { pinLookup } from "../src/lib/security.ts";
import { shareTips, splitOvertime, workedDays } from "../src/lib/staff.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let manager = "";
let spiceId = "";
let kor = "";
let ind = "";
const SUPER = { tenantId: null, isSuperAdmin: true } as const;
const staff: Record<string, { id: string; pin: string }> = {};

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}
const login = async (email: string, password: string, tenantSlug: string) =>
  (await call("/auth/login", { method: "POST", body: { email, password, tenantSlug } })).body as { token: string; user: { id: string; tenantId: string } };

async function cleanup() {
  await withContext(SUPER, async (tx) => {
    await tx.query("delete from users where tenant_id = $1 and name like 'Edge %'", [spiceId]);
    await tx.query("delete from staff_settings where tenant_id = $1", [spiceId]);
  });
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const o = await login("owner@spicegarden.test", "Owner!2026", "sg883456");
  owner = o.token; spiceId = o.user.tenantId;
  manager = (await login("manager@spicegarden.test", "Manager!2026", "sg883456")).token; // works at Indiranagar only
  const outlets = (await call("/outlets", { token: owner })).body.outlets;
  kor = outlets.find((x: any) => x.code === "BLR-KOR").id;
  ind = outlets.find((x: any) => x.code === "BLR-IND").id;
  await cleanup();
  await withContext(SUPER, async (tx) => {
    for (const [key, role, pin] of [["night", "waiter", "57101"], ["leaver", "cashier", "57102"], ["mover", "waiter", "57103"], ["double", "waiter", "57104"]] as const) {
      const u = (await tx.query("insert into users (tenant_id, name, role, pin_lookup) values ($1, $2, $3, $4) returning id", [spiceId, `Edge ${key}`, role, pinLookup(spiceId, pin)])).rows[0];
      await tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3)", [spiceId, u.id, kor]);
      staff[key] = { id: u.id, pin };
    }
  });
});

after(async () => {
  await cleanup();
  server.close();
  await pool.end();
});

describe("clock-ins at the same moment", () => {
  it("two simultaneous clock-ins for one person make exactly one entry", async () => {
    const tries = await Promise.all(Array.from({ length: 6 }, () =>
      call("/staff/clock", { method: "POST", token: owner, body: { outletId: kor, pin: staff.double.pin, action: "in" } })));
    const ok = tries.filter((t) => t.status === 200).length;
    assert.equal(ok, 1, `statuses: ${tries.map((t) => t.status).join(",")}`);
    assert.ok(tries.every((t) => t.status === 200 || t.status === 409));
    const open = (await withContext(SUPER, (tx) => tx.query("select count(*)::int as n from time_entries where user_id = $1 and clock_out is null", [staff.double.id]))).rows[0].n;
    assert.equal(open, 1);
    const outs = await Promise.all(Array.from({ length: 4 }, () =>
      call("/staff/clock", { method: "POST", token: owner, body: { outletId: kor, pin: staff.double.pin, action: "out" } })));
    assert.equal(outs.filter((t) => t.status === 200).length, 1);
  });
});

describe("night shifts and month ends", () => {
  it("a 22:00–06:00 shift belongs to the day it started, with its overtime there", async () => {
    // 22:00 on 31 Jan 2025 to 08:30 on 1 Feb 2025 (IST): 10.5 h, all on 31 January.
    const r = await call("/staff/attendance", { method: "POST", token: owner, body: { outletId: kor, userId: staff.night.id, clockIn: "2025-01-31T22:00:00+05:30", clockOut: "2025-02-01T08:30:00+05:30", note: "Night stock count" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const days = await withContext(SUPER, (tx) => workedDays(tx, [kor], "2025-01-01", "2025-02-28"));
    const mine = days.filter((d) => d.userId === staff.night.id);
    assert.deepEqual(mine, [{ userId: staff.night.id, day: "2025-01-31", hours: 10.5 }]);
    const ot = splitOvertime(mine, 9).get(staff.night.id)!;
    assert.deepEqual([ot.regular, ot.overtime], [9, 1.5]);
    // January's payroll has it; February's doesn't.
    const jan = (await call(`/staff/payroll?outletId=${kor}&from=2025-01-01&to=2025-01-31`, { token: owner })).body.rows.find((x: any) => x.userId === staff.night.id);
    const feb = (await call(`/staff/payroll?outletId=${kor}&from=2025-02-01&to=2025-02-28`, { token: owner })).body.rows.find((x: any) => x.userId === staff.night.id);
    assert.deepEqual([jan.hours, jan.overtimeHours], [10.5, 1.5]);
    assert.equal(feb, undefined);
  });

  it("a shift can't be longer than 24 hours or end before it starts", async () => {
    assert.equal((await call("/staff/attendance", { method: "POST", token: owner, body: { outletId: kor, userId: staff.night.id, clockIn: "2025-03-01T08:00:00+05:30", clockOut: "2025-03-02T09:00:00+05:30", note: "too long" } })).status, 400);
    assert.equal((await call("/staff/attendance", { method: "POST", token: owner, body: { outletId: kor, userId: staff.night.id, clockIn: "2025-03-01T08:00:00+05:30", clockOut: "2025-03-01T07:00:00+05:30", note: "backwards" } })).status, 400);
  });

  it("a roster shift past midnight blocks the next morning's early shift, but not a later one", async () => {
    const put = (day: string, starts: string, ends: string) => call("/staff/roster/shift", { method: "PUT", token: owner, body: { outletId: kor, userId: staff.night.id, day, starts, ends } });
    assert.equal((await put("2030-06-10", "20:00", "04:00")).status, 200);
    assert.equal((await put("2030-06-11", "03:30", "08:00")).status, 409);
    assert.equal((await put("2030-06-11", "04:00", "08:00")).status, 200, "starting exactly when the night shift ends is fine");
    assert.equal((await put("2030-06-09", "21:00", "21:00")).status, 400, "start and end the same");
  });
});

describe("leave in payroll", () => {
  it("half days count 0.5, and leave across a month end is split between the months", async () => {
    await call("/staff/leave", { method: "POST", token: owner, body: { userId: staff.night.id, kind: "casual", fromDay: "2025-01-15", toDay: "2025-01-15", halfDay: true } });
    await call("/staff/leave", { method: "POST", token: owner, body: { userId: staff.night.id, kind: "unpaid", fromDay: "2025-01-30", toDay: "2025-02-02" } });
    const jan = (await call(`/staff/payroll?outletId=${kor}&from=2025-01-01&to=2025-01-31`, { token: owner })).body.rows.find((x: any) => x.userId === staff.night.id);
    const feb = (await call(`/staff/payroll?outletId=${kor}&from=2025-02-01&to=2025-02-28`, { token: owner })).body.rows.find((x: any) => x.userId === staff.night.id);
    assert.deepEqual([jan.paidLeaveDays, jan.unpaidLeaveDays], [0.5, 2], "30 and 31 January");
    assert.deepEqual([feb.paidLeaveDays, feb.unpaidLeaveDays], [0, 2], "1 and 2 February");
  });
});

describe("who can use the clock", () => {
  it("a deactivated person's PIN stops working at once", async () => {
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: owner, body: { outletId: kor, pin: staff.leaver.pin } })).status, 200);
    await withContext(SUPER, (tx) => tx.query("update users set is_active = false where id = $1", [staff.leaver.id]));
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: owner, body: { outletId: kor, pin: staff.leaver.pin } })).status, 422);
  });

  it("moved to another outlet, they clock in there, not here", async () => {
    await withContext(SUPER, (tx) => tx.query("update user_outlets set outlet_id = $2 where user_id = $1", [staff.mover.id, ind]));
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: owner, body: { outletId: kor, pin: staff.mover.pin } })).status, 422);
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: owner, body: { outletId: ind, pin: staff.mover.pin } })).status, 200);
  });

  it("someone still clocked in at one outlet can't clock in at another", async () => {
    await withContext(SUPER, (tx) => tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3)", [spiceId, staff.mover.id, kor]));
    assert.equal((await call("/staff/clock", { method: "POST", token: owner, body: { outletId: ind, pin: staff.mover.pin, action: "in" } })).status, 200);
    const there = await call("/staff/clock", { method: "POST", token: owner, body: { outletId: kor, pin: staff.mover.pin, action: "in" } });
    assert.equal(there.status, 409);
    assert.match(there.body.error, /another outlet/);
    assert.equal((await call("/staff/clock", { method: "POST", token: owner, body: { outletId: kor, pin: staff.mover.pin, action: "out" } })).status, 409, "clock out where you clocked in");
    assert.equal((await call("/staff/clock", { method: "POST", token: owner, body: { outletId: ind, pin: staff.mover.pin, action: "out" } })).status, 200);
  });

  it("a manager of another outlet can't touch this outlet's staff", async () => {
    assert.equal((await call(`/staff/roster?outletId=${kor}&week=2030-06-10`, { token: manager })).status, 403);
    assert.equal((await call("/staff/attendance", { method: "POST", token: manager, body: { outletId: kor, userId: staff.night.id, clockIn: "2025-03-05T10:00:00+05:30", clockOut: "2025-03-05T12:00:00+05:30", note: "not mine" } })).status, 403);
    assert.equal((await call(`/staff/people/${staff.night.id}/rate`, { method: "PUT", token: manager, body: { hourlyRate: 1 } })).status, 403);
    assert.equal((await call("/staff/clock/identify", { method: "POST", token: manager, body: { outletId: kor, pin: staff.night.pin } })).status, 403);
  });
});

describe("tip shares", () => {
  it("always add up to the pool exactly, and follow hours x weight, over 500 random splits", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const roles = ["waiter", "cashier", "kitchen", "manager"];
    const weights = { waiter: 1, cashier: 0.5, kitchen: 0.75, manager: 0 };
    for (let k = 0; k < 500; k++) {
      const total = Math.round(rnd() * 50000 * 100) / 100;
      const people = Array.from({ length: 1 + Math.floor(rnd() * 15) }, (_, i) => ({ userId: `u${i}`, name: `U${i}`, role: roles[Math.floor(rnd() * 4)], hours: Math.round(rnd() * 60 * 100) / 100 }));
      const shares = shareTips(total, people, weights);
      const points = shares.reduce((s, p) => s + p.hours * p.weight, 0);
      if (!points) continue;
      const sumPaise = shares.reduce((s, p) => s + Math.round(p.amount * 100), 0);
      assert.equal(sumPaise, Math.round(total * 100), `case ${k}: shares must add up to the total`);
      for (const s of shares) {
        assert.ok(Math.abs(s.amount - (total * s.hours * s.weight) / points) <= 0.01 + 1e-9, `case ${k}: each share within a paisa of exact`);
        assert.ok(s.weight > 0, "a role with weight 0 is left out");
      }
    }
  });
});
