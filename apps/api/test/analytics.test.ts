// Monthly analytics: figures against hand-computed numbers, month-on-month and year-on-year, month to date,
// access, the PDF, and the monthly email (settings, sending now, and the scheduler with retries).
// Inserts orders in March 2024, February 2024 and March 2023 at the Koramangala outlet (dates no other test uses)
// and removes them afterwards.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { periodsFor } from "../src/lib/analytics.ts";
import { outbox } from "../src/lib/mailer.ts";
import { runMonthlyReports } from "../src/lib/monthlyReports.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let manager = "";
let urban = "";
let spiceId = "";
let kor = "";
let ind = "";
let tables: string[] = [];
const dish: Record<string, string> = {};
let menuCreated: { id: string; created_at: Date }[] = [];
const SUPER = { tenantId: null, isSuperAdmin: true } as const;

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, headers: res.headers, body: (type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer())) as any };
}

const login = async (email: string, password: string, tenantSlug: string) =>
  (await call("/auth/login", { method: "POST", body: { email, password, tenantSlug } })).body as { token: string; user: { tenantId: string } };

let orderNo = 9000;
/** A finished order with its lines and payments, as the order flow would leave it. Times are IST. */
async function order(o: {
  day: string; type: "dine_in" | "takeaway" | "delivery"; source: "pos" | "waiter" | "qr"; total: number; status?: "paid" | "cancelled";
  table?: number; guests?: number; at: string; minutes?: number; items: [string, number, number][]; pays?: [string, number][];
}) {
  await withContext(SUPER, async (tx) => {
    const created = `${o.day}T${o.at}:00+05:30`;
    const row = (await tx.query(
      `insert into orders (tenant_id, outlet_id, order_no, business_day, type, source, table_id, status, guests, subtotal, tax_total, total, paid_total, created_at, closed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$10,$12,$13, $13::timestamptz + make_interval(mins => $14)) returning id`,
      [spiceId, kor, orderNo++, o.day, o.type, o.source, o.table === undefined ? null : tables[o.table], o.status ?? "paid", o.guests ?? null,
        o.total, 0, o.status === "cancelled" ? 0 : o.total, created, o.minutes ?? 30],
    )).rows[0];
    for (const [name, qty, price] of o.items) {
      await tx.query(
        "insert into order_items (tenant_id, order_id, item_id, name, qty, unit_price, tax_rate, station, status) values ($1,$2,$3,$4,$5,$6,5,'kitchen','served')",
        [spiceId, row.id, dish[name], name, qty, price],
      );
    }
    for (const [method, amount] of o.pays ?? []) {
      await tx.query("insert into payments (tenant_id, outlet_id, order_id, method, amount, status) values ($1,$2,$3,$4,$5,'captured')", [spiceId, kor, row.id, method, amount]);
    }
  });
}

async function cleanup() {
  await withContext(SUPER, async (tx) => {
    await tx.query("delete from orders where outlet_id = $1 and business_day < '2025-01-01'", [kor]);
    await tx.query("delete from business_days where outlet_id = $1 and day < '2025-01-01'", [kor]);
    await tx.query("delete from report_deliveries where tenant_id = $1", [spiceId]);
    await tx.query("delete from report_settings where tenant_id = $1", [spiceId]);
  });
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const o = await login("owner@spicegarden.test", "Owner!2026", "sg883456");
  owner = o.token;
  spiceId = o.user.tenantId;
  manager = (await login("manager@spicegarden.test", "Manager!2026", "sg883456")).token;
  urban = (await login("owner@urbanbites.test", "Owner!2026", "ub894210")).token;
  const outlets = (await call("/outlets", { token: owner })).body.outlets;
  kor = outlets.find((x: any) => x.code === "BLR-KOR").id;
  ind = outlets.find((x: any) => x.code === "BLR-IND").id;
  const menu = (await call(`/menu?outletId=${kor}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
  for (const n of ["Butter Naan", "Paneer Tikka", "Dal Makhani", "Masala Chaas"]) dish[n] = menu.find((i: any) => i.name === n).id;
  await cleanup();

  // The seeded menu is younger than 2024; date it back so it counts as "on the menu" for the slowest-dishes list.
  menuCreated = (await withContext(SUPER, (tx) => tx.query("select id, created_at from menu_items where tenant_id = $1", [spiceId]))).rows;
  await withContext(SUPER, (tx) => tx.query("update menu_items set created_at = '2020-01-01' where tenant_id = $1", [spiceId]));

  tables = (await withContext(SUPER, (tx) => tx.query("select id from dining_tables where outlet_id = $1 and is_active order by name", [kor]))).rows.map((r) => r.id);
  // March 2024 (Fri 1st). Expected: 5 paid orders, ₹5,400; 1 cancelled.
  await order({ day: "2024-03-01", type: "dine_in", source: "waiter", table: 0, guests: 2, total: 1000, at: "13:10", minutes: 50, items: [["Butter Naan", 5, 60], ["Paneer Tikka", 2, 280], ["Dal Makhani", 1, 260]], pays: [["cash", 1000]] });
  await order({ day: "2024-03-02", type: "dine_in", source: "qr", table: 1, guests: 4, total: 2000, at: "19:00", minutes: 60, items: [["Paneer Tikka", 4, 280]], pays: [["upi", 2000]] });
  await order({ day: "2024-03-02", type: "takeaway", source: "pos", total: 500, at: "19:30", items: [["Butter Naan", 2, 60]], pays: [["card", 300], ["cash", 200]] });
  await order({ day: "2024-03-08", type: "delivery", source: "pos", total: 1500, at: "13:45", items: [["Masala Chaas", 3, 70]], pays: [["online", 1500]] });
  await order({ day: "2024-03-09", type: "takeaway", source: "pos", total: 999, status: "cancelled", at: "15:00", items: [["Butter Naan", 1, 60]] });
  await order({ day: "2024-03-10", type: "dine_in", source: "pos", table: 0, guests: 2, total: 400, at: "12:00", minutes: 2, items: [["Dal Makhani", 1, 260]], pays: [["cash", 400]] });
  // February 2024: ₹4,000. March 2023: ₹2,700.
  await order({ day: "2024-02-05", type: "takeaway", source: "pos", total: 4000, at: "20:00", items: [["Butter Naan", 10, 60]], pays: [["cash", 4000]] });
  await order({ day: "2023-03-15", type: "dine_in", source: "waiter", table: 0, guests: 3, total: 2700, at: "21:00", items: [["Paneer Tikka", 3, 280]], pays: [["upi", 2700]] });
  // Trading days in March 2024: five business days.
  await withContext(SUPER, (tx) => tx.query(
    `insert into business_days (tenant_id, outlet_id, day, status, opened_at, closed_at)
     select $1, $2, d::date, 'closed', d, d + interval '12 hours' from unnest(array['2024-03-01','2024-03-02','2024-03-08','2024-03-09','2024-03-10']::date[]) d
     on conflict do nothing`, [spiceId, kor]));
});

after(async () => {
  await cleanup();
  for (const m of menuCreated) await withContext(SUPER, (tx) => tx.query("update menu_items set created_at = $2 where id = $1", [m.id, m.created_at]));
  delete process.env.SMTP_URL;
  server.close();
  await pool.end();
});

describe("periods", () => {
  it("compares a month with the month before and the same month last year", () => {
    const p = periodsFor("2024-03");
    assert.deepEqual([p.cur.from, p.cur.to, p.prev.from, p.prev.to, p.ly.from, p.ly.to], ["2024-03-01", "2024-03-31", "2024-02-01", "2024-02-29", "2023-03-01", "2023-03-31"]);
    assert.equal(p.partial, false);
    const jan = periodsFor("2025-01");
    assert.equal(jan.prev.from, "2024-12-01", "January's previous month is last December");
  });

  it("a running month is compared day for day (month to date)", () => {
    const p = periodsFor("2026-12", "2026-12-05");
    assert.equal(p.partial, true);
    assert.deepEqual([p.cur.to, p.prev.to, p.ly.to], ["2026-12-05", "2026-11-05", "2025-12-05"]);
    assert.equal(p.cur.label, "1–5 Dec 2026");
    const end = periodsFor("2026-03", "2026-03-31");
    assert.equal(end.prev.to, "2026-02-28", "never past the end of a shorter month");
  });
});

describe("the monthly report", () => {
  let r: any;
  before(async () => {
    const res = await call(`/analytics/monthly?month=2024-03&outletId=${kor}`, { token: owner });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    r = res.body;
  });

  it("totals: paid orders only, average bill and sales per dine-in guest", () => {
    const c = r.totals.cur;
    assert.equal(c.netSales, 5400);
    assert.equal(c.orders, 5);
    assert.equal(c.cancelled, 1);
    assert.equal(c.avgBill, 1080);
    assert.equal(c.dineInOrders, 3);
    assert.equal(c.guests, 8);
    assert.equal(c.perCover, 425);
  });

  it("month on month and year on year", () => {
    assert.equal(r.totals.prev.netSales, 4000);
    assert.equal(r.totals.ly.netSales, 2700);
    assert.equal(r.partial, false);
  });

  it("by channel, by source and by payment method; payments add up to sales", () => {
    const ch = Object.fromEntries(r.byChannel.map((c: any) => [c.type, c]));
    assert.deepEqual([ch.dine_in.sales, ch.dine_in.orders, ch.takeaway.sales, ch.delivery.sales], [3400, 3, 500, 1500]);
    assert.equal(ch.takeaway.prevSales, 4000);
    assert.equal(ch.dine_in.lySales, 2700);
    const src = Object.fromEntries(r.bySource.map((s: any) => [s.source, s.sales]));
    assert.deepEqual(src, { pos: 2400, qr: 2000, waiter: 1000 });
    const pay = Object.fromEntries(r.byPayment.map((p: any) => [p.method, p]));
    assert.deepEqual([pay.cash.amount, pay.cash.count, pay.upi.amount, pay.card.amount, pay.online.amount], [1600, 3, 2000, 300, 1500]);
    assert.equal(r.byPayment.reduce((s: number, p: any) => s + p.amount, 0), r.totals.cur.netSales);
    assert.equal(pay.cash.prevAmount, 4000);
    assert.equal(pay.upi.lyAmount, 2700);
  });

  it("best dishes by sales, with last month's quantity; slowest include dishes that sold nothing", () => {
    assert.deepEqual(r.bestDishes.map((d: any) => [d.name, d.qty, d.sales]), [["Paneer Tikka", 6, 1680], ["Dal Makhani", 2, 520], ["Butter Naan", 7, 420], ["Masala Chaas", 3, 210]]);
    assert.equal(r.bestDishes.find((d: any) => d.name === "Butter Naan").prevQty, 10);
    assert.ok(r.worstDishes.length > 0);
    assert.equal(r.worstDishes[0].qty, 0, "dishes nobody ordered come first");
    for (const b of r.bestDishes) assert.ok(!r.worstDishes.some((d: any) => d.name === b.name), `${b.name} is a best seller, not a slow one`);
    const sales = r.worstDishes.map((d: any) => d.sales);
    assert.deepEqual(sales, [...sales].sort((a: number, b: number) => a - b), "least earning first");
  });

  it("table turnover and dine-in time per outlet", () => {
    const o = r.byOutlet[0];
    assert.equal(o.tradingDays, 5);
    assert.equal(o.tables, tables.length);
    assert.equal(o.turnover, Math.round((3 / (tables.length * 5)) * 100) / 100);
    assert.equal(o.avgDiningMinutes, 55, "50 and 60 minutes; the 2-minute bill is left out");
  });

  it("peak hours and weekdays, in the outlet's time zone", () => {
    const cell = (dow: number, hour: number) => r.heatmap.find((c: any) => c.dow === dow && c.hour === hour);
    assert.deepEqual([cell(4, 13).orders, cell(4, 13).sales], [2, 2500], "Friday 13:00");
    assert.deepEqual([cell(5, 19).orders, cell(5, 19).sales], [2, 2500], "Saturday 19:00");
    assert.equal(cell(6, 12).orders, 1, "Sunday 12:00");
    const fri = r.byWeekday[4], sun = r.byWeekday[6];
    assert.deepEqual([fri.sales, fri.days, fri.avgSales], [2500, 5, 500]);
    assert.deepEqual([sun.sales, sun.days, sun.avgSales], [400, 5, 80]);
    assert.equal(r.byHour.find((h: any) => h.hour === 19).orders, 2);
  });

  it("daily sales against last month, and a 12-month trend", () => {
    assert.equal(r.daily.length, 31);
    assert.equal(r.daily[1].sales, 2500);
    assert.equal(r.daily[4].prevSales, 4000);
    assert.equal(r.daily[29].prevSales, null, "February has no 30th");
    assert.equal(r.trend.length, 12);
    assert.equal(r.trend[11].month, "2024-03");
    assert.equal(r.trend[11].sales, 5400);
    assert.equal(r.trend.find((t: any) => t.month === "2024-02").sales, 4000);
    assert.equal(r.trend[0].month, "2023-04", "12 months: April 2023 to March 2024");
  });

  it("all outlets together, and one outlet compared with another", async () => {
    const all = (await call("/analytics/monthly?month=2024-03", { token: owner })).body;
    assert.equal(all.outlets.length, 2);
    assert.equal(all.totals.cur.netSales, 5400, "Indiranagar had no sales then");
    assert.deepEqual(all.byOutlet.map((o: any) => o.sales).sort(), [0, 5400]);
  });
});

describe("who can see it", () => {
  it("managers see their outlets only; other restaurants see nothing of this one", async () => {
    assert.equal((await call(`/analytics/monthly?month=2024-03&outletId=${kor}`, { token: manager })).status, 403, "the manager works at Indiranagar");
    const mine = (await call("/analytics/monthly?month=2024-03", { token: manager })).body;
    assert.deepEqual(mine.outlets.map((o: any) => o.id), [ind]);
    assert.equal(mine.totals.cur.netSales, 0);
    assert.equal((await call(`/analytics/monthly?month=2024-03&outletId=${kor}`, { token: urban })).status, 403);
    const theirs = (await call("/analytics/monthly?month=2024-03", { token: urban })).body;
    assert.ok(!theirs.outlets.some((o: any) => o.id === kor));
  });

  it("refuses a month that hasn't started, and a bad month", async () => {
    assert.equal((await call("/analytics/monthly?month=2999-01", { token: owner })).status, 400);
    assert.equal((await call("/analytics/monthly?month=2024-13", { token: owner })).status, 400);
    assert.equal((await call("/analytics/monthly", { token: owner })).status, 400);
  });
});

describe("PDF export", () => {
  it("downloads a PDF of the month", async () => {
    const res = await call(`/analytics/monthly.pdf?month=2024-03&outletId=${kor}`, { token: owner });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/pdf");
    assert.match(res.headers.get("content-disposition") ?? "", /attachment; filename="Spice Garden 2024-03 Spice Garden Koramangala\.pdf"/);
    assert.equal((res.body as Buffer).subarray(0, 5).toString(), "%PDF-");
    assert.ok((res.body as Buffer).length > 2000);
    assert.equal((await call(`/analytics/monthly.pdf?month=2024-03&outletId=${kor}`, { token: urban })).status, 403);
  });
});

describe("monthly email", () => {
  it("owner-only settings: off by default with the owner's address suggested", async () => {
    const r = await call("/analytics/report-settings", { token: owner });
    assert.equal(r.status, 200);
    assert.equal(r.body.settings.monthly_email, false);
    assert.deepEqual(r.body.settings.recipients, ["owner@spicegarden.test"]);
    assert.equal((await call("/analytics/report-settings", { token: manager })).status, 403);
    assert.equal((await call("/analytics/report-settings", { method: "PUT", token: owner, body: { monthlyEmail: true, recipients: [] } })).status, 400);
    assert.equal((await call("/analytics/report-settings", { method: "PUT", token: owner, body: { monthlyEmail: true, recipients: ["not-an-email"] } })).status, 400);
    const ok = await call("/analytics/report-settings", { method: "PUT", token: owner, body: { monthlyEmail: true, recipients: ["Owner@SpiceGarden.test", "accounts@spicegarden.test", "owner@spicegarden.test"] } });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.settings.recipients, ["owner@spicegarden.test", "accounts@spicegarden.test"], "lower-cased, no duplicates");
  });

  it("sending needs email set up on the server", async () => {
    delete process.env.SMTP_URL;
    const r = await call("/analytics/report-settings/send", { method: "POST", token: owner, body: { month: "2024-03" } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Email is not set up/);
    assert.equal((await call("/analytics/report-settings", { token: owner })).body.emailConfigured, false);
  });

  it("send now: the email has the headline figures and the PDF attached", async () => {
    process.env.SMTP_URL = "test:outbox";
    outbox.length = 0;
    const r = await call("/analytics/report-settings/send", { method: "POST", token: owner, body: { month: "2024-03" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.delivery.status, "sent");
    assert.equal(outbox.length, 1);
    const m = outbox[0];
    assert.deepEqual(m.to, ["owner@spicegarden.test", "accounts@spicegarden.test"]);
    assert.match(m.subject, /^Spice Garden: March 2024 report · ₹5,400 net sales$/);
    assert.match(m.html, /\+35\.0%/, "vs last month");
    assert.match(m.html, /\+100\.0%/, "vs last year");
    assert.match(m.text, /Best-selling dish: Paneer Tikka/);
    assert.equal(m.attachments?.[0].contentType, "application/pdf");
    assert.equal(m.attachments![0].content.subarray(0, 5).toString(), "%PDF-");
  });

  it("a send that fails is logged with the reason", async () => {
    process.env.SMTP_URL = "test:fail";
    const r = await call("/analytics/report-settings/send", { method: "POST", token: owner, body: { month: "2024-03" } });
    assert.equal(r.status, 502);
    assert.equal(r.body.delivery.status, "failed");
    assert.match(r.body.error, /refused/);
    const log = (await call("/analytics/report-settings", { token: owner })).body.deliveries;
    assert.deepEqual(log.slice(0, 2).map((d: any) => [d.trigger, d.status]), [["manual", "failed"], ["manual", "sent"]]);
  });

  it("the scheduler sends last month's report once, from 08:00 on the 1st, and retries a failure after an hour", async () => {
    process.env.SMTP_URL = "test:outbox";
    outbox.length = 0;
    const auto = () => withContext(SUPER, async (tx) => (await tx.query("select * from report_deliveries where tenant_id = $1 and trigger = 'auto'", [spiceId])).rows);

    await runMonthlyReports(new Date("2024-04-01T01:00:00Z")); // 06:30 IST: too early
    assert.equal((await auto()).length, 0);
    await runMonthlyReports(new Date("2024-04-01T03:00:00Z")); // 08:30 IST
    let rows = await auto();
    assert.deepEqual(rows.map((d) => [d.month, d.status]), [["2024-03", "sent"]]);
    assert.equal(outbox.filter((m) => m.subject.includes("March 2024")).length, 1);
    await runMonthlyReports(new Date("2024-04-01T05:00:00Z"));
    await runMonthlyReports(new Date("2024-04-03T05:00:00Z"));
    assert.equal(outbox.filter((m) => m.subject.includes("March 2024")).length, 1, "never twice");

    // May: the mail server fails, then recovers.
    process.env.SMTP_URL = "test:fail";
    await runMonthlyReports(new Date("2024-05-01T04:00:00Z"));
    rows = (await auto()).filter((d) => d.month === "2024-04");
    assert.deepEqual([rows[0].status, rows[0].attempts], ["failed", 1]);
    process.env.SMTP_URL = "test:outbox";
    await runMonthlyReports(new Date("2024-05-01T04:10:00Z"));
    assert.equal((await auto()).find((d) => d.month === "2024-04").attempts, 1, "not again within the hour");
    await withContext(SUPER, (tx) => tx.query("update report_deliveries set created_at = now() - interval '2 hours' where tenant_id = $1 and month = '2024-04'", [spiceId]));
    await runMonthlyReports(new Date("2024-05-01T06:00:00Z"));
    const retried = (await auto()).find((d) => d.month === "2024-04");
    assert.deepEqual([retried.status, retried.attempts], ["sent", 2]);
  });

  it("turned off, nothing is sent", async () => {
    await call("/analytics/report-settings", { method: "PUT", token: owner, body: { monthlyEmail: false, recipients: ["owner@spicegarden.test"] } });
    outbox.length = 0;
    await runMonthlyReports(new Date("2024-06-01T05:00:00Z"));
    assert.equal(outbox.length, 0);
  });
});
