// Monthly analytics: one month against the month before (MoM) and the same month last year (YoY), by outlet,
// channel and payment method; best and worst dishes; peak hours and days; table turnover; average bill.
// Sales count paid orders on their business day (the day close's day), in each outlet's own time zone.
// Shared by the dashboard, the PDF export and the monthly email, so all three show the same numbers.
import type { Tx } from "../db.ts";

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface Period { label: string; from: string; to: string; days: number }

/**
 * "2026-11" → the month, the month before and the same month a year earlier (first and last day).
 * With `today` inside the month, it is month to date: all three periods stop at today's day number,
 * so the 1st–5th is compared with the 1st–5th, not with a whole month.
 */
export function periodsFor(month: string, today?: string): { cur: Period; prev: Period; ly: Period; partial: boolean; throughDay: number } {
  const [y, m] = month.split("-").map(Number);
  const make = (yy: number, mm: number): Period => {
    const d = new Date(Date.UTC(yy, mm - 1, 1));
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
    const iso = (x: Date) => x.toISOString().slice(0, 10);
    return {
      label: d.toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }),
      from: iso(d), to: iso(last), days: last.getUTCDate(),
    };
  };
  const cur = make(y, m), prev = make(y, m - 1), ly = make(y - 1, m);
  if (!today || today.slice(0, 7) !== month) return { cur, prev, ly, partial: false, throughDay: cur.days };
  const day = Number(today.slice(8, 10));
  const cut = (p: Period): Period => {
    const n = Math.min(day, p.days);
    const short = new Date(`${p.from}T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
    return { ...p, label: n === 1 ? `1 ${short}` : `1–${n} ${short}`, to: `${p.from.slice(0, 8)}${String(n).padStart(2, "0")}`, days: n };
  };
  return { cur: { ...cut(cur), days: cur.days }, prev: cut(prev), ly: cut(ly), partial: true, throughDay: day };
}

/** Percentage change, or null when there is nothing to compare with. */
export const change = (now: number, before: number) => (before > 0 ? round2(((now - before) / before) * 100) : null);

export interface Totals {
  netSales: number; grossSales: number; discounts: number; tax: number; tips: number;
  orders: number; cancelled: number; avgBill: number;
  dineInOrders: number; dineInSales: number; guests: number; perCover: number;
}

async function totalsFor(tx: Tx, outlets: string[], p: Period): Promise<Totals> {
  const r = (await tx.query(
    `select count(*) filter (where status = 'paid')::int as orders,
            count(*) filter (where status = 'cancelled')::int as cancelled,
            coalesce(sum(total) filter (where status = 'paid'), 0) as net_sales,
            coalesce(sum(subtotal) filter (where status = 'paid'), 0) as gross_sales,
            coalesce(sum(discount) filter (where status = 'paid'), 0) as discounts,
            coalesce(sum(tax_total) filter (where status = 'paid'), 0) as tax,
            coalesce(sum(tip_total) filter (where status = 'paid'), 0) as tips,
            count(*) filter (where status = 'paid' and type = 'dine_in')::int as dine_in_orders,
            coalesce(sum(total) filter (where status = 'paid' and type = 'dine_in'), 0) as dine_in_sales,
            coalesce(sum(guests) filter (where status = 'paid' and type = 'dine_in' and guests > 0), 0)::int as guests,
            coalesce(sum(total) filter (where status = 'paid' and type = 'dine_in' and guests > 0), 0) as covered_sales
       from orders where outlet_id = any($1::uuid[]) and business_day between $2::date and $3::date`,
    [outlets, p.from, p.to],
  )).rows[0];
  const netSales = Number(r.net_sales);
  return {
    netSales, grossSales: Number(r.gross_sales), discounts: Number(r.discounts), tax: Number(r.tax), tips: Number(r.tips),
    orders: r.orders, cancelled: r.cancelled, avgBill: r.orders ? round2(netSales / r.orders) : 0,
    dineInOrders: r.dine_in_orders, dineInSales: Number(r.dine_in_sales), guests: r.guests,
    perCover: r.guests ? round2(Number(r.covered_sales) / r.guests) : 0,
  };
}

export interface MonthlyReport {
  month: string;
  periods: { cur: Period; prev: Period; ly: Period };
  /** The month is still running: every comparison is month to date, up to `throughDay`. */
  partial: boolean;
  throughDay: number;
  outlets: { id: string; name: string }[];
  totals: { cur: Totals; prev: Totals; ly: Totals };
  /** Sales per day of the month, this month and last month (by day number). */
  daily: { day: number; sales: number | null; orders: number | null; prevSales: number | null }[];
  /** The 12 months ending with this one. */
  trend: { month: string; label: string; sales: number; orders: number }[];
  byOutlet: {
    id: string; name: string; sales: number; orders: number; avgBill: number; prevSales: number; lySales: number;
    tables: number; tradingDays: number; dineInOrders: number; turnover: number | null; avgDiningMinutes: number | null;
  }[];
  byChannel: { type: string; sales: number; orders: number; prevSales: number; lySales: number }[];
  bySource: { source: string; orders: number; sales: number }[];
  byPayment: { method: string; amount: number; count: number; prevAmount: number; lyAmount: number }[];
  bestDishes: { name: string; qty: number; sales: number; prevQty: number }[];
  worstDishes: { name: string; qty: number; sales: number; category: string | null }[];
  /** Orders by weekday (0 = Monday) and hour, in each outlet's own time zone. */
  heatmap: { dow: number; hour: number; orders: number; sales: number }[];
  byWeekday: { dow: number; sales: number; orders: number; days: number; avgSales: number }[];
  byHour: { hour: number; orders: number; sales: number }[];
}

/** Builds the month's report for the given outlets (already checked against the caller's access). */
export async function monthlyReport(tx: Tx, month: string, outletIds: string[]): Promise<MonthlyReport> {
  const outlets = (await tx.query<{ id: string; name: string }>(
    "select id, name from outlets where id = any($1::uuid[]) order by outlet_no, name", [outletIds],
  )).rows;
  // Today at the first outlet (the restaurant's time zone), to tell a running month from a finished one.
  const today = (await tx.query<{ d: string }>(
    "select (now() at time zone coalesce((select timezone from outlets where id = ($1::uuid[])[1]), 'Asia/Kolkata'))::date::text as d", [outletIds],
  )).rows[0].d;
  const p3 = periodsFor(month, today);
  const periods = { cur: p3.cur, prev: p3.prev, ly: p3.ly };
  const { cur, prev, ly } = periods;
  const ids = outlets.map((o) => o.id);
  const tc = await totalsFor(tx, ids, cur);
  const tp = await totalsFor(tx, ids, prev);
  const tl = await totalsFor(tx, ids, ly);

  const dailyRows = (await tx.query(
    `select extract(day from business_day)::int as day, business_day >= $2::date as cur,
            coalesce(sum(total), 0) as sales, count(*)::int as orders
       from orders where outlet_id = any($1::uuid[]) and status = 'paid'
        and (business_day between $2::date and $3::date or business_day between $4::date and $5::date)
      group by 1, 2`,
    [ids, cur.from, cur.to, prev.from, periodsFor(month).prev.to],
  )).rows;
  // The whole month by day; days still to come are empty. Last month is shown in full for context.
  const prevDays = periodsFor(month).prev.days;
  const daily = Array.from({ length: cur.days }, (_, i) => {
    const d = i + 1;
    const c = dailyRows.find((r) => r.cur && r.day === d);
    const p = dailyRows.find((r) => !r.cur && r.day === d);
    const future = d > p3.throughDay;
    return { day: d, sales: future ? null : Number(c?.sales ?? 0), orders: future ? null : c?.orders ?? 0, prevSales: d <= prevDays ? Number(p?.sales ?? 0) : null };
  });

  const trendFrom = periodsFor(`${Number(month.slice(0, 4)) - 1}-${month.slice(5)}`).cur.from;
  const trendRows = (await tx.query(
    `select to_char(business_day, 'YYYY-MM') as month, coalesce(sum(total), 0) as sales, count(*)::int as orders
       from orders where outlet_id = any($1::uuid[]) and status = 'paid' and business_day >= ($2::date + interval '1 month')::date and business_day <= $3::date
      group by 1`,
    [ids, trendFrom, cur.to],
  )).rows;
  const trend = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 - (11 - i), 1));
    const key = d.toISOString().slice(0, 7);
    const r = trendRows.find((x) => x.month === key);
    return { month: key, label: d.toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" }), sales: Number(r?.sales ?? 0), orders: r?.orders ?? 0 };
  });

  const byOutletRows = (await tx.query(
    `select ot.id, ot.name,
            coalesce(sum(o.total) filter (where o.business_day between $2::date and $3::date), 0) as sales,
            count(o.id) filter (where o.business_day between $2::date and $3::date)::int as orders,
            coalesce(sum(o.total) filter (where o.business_day between $4::date and $5::date), 0) as prev_sales,
            coalesce(sum(o.total) filter (where o.business_day between $6::date and $7::date), 0) as ly_sales,
            count(o.id) filter (where o.business_day between $2::date and $3::date and o.type = 'dine_in')::int as dine_in_orders,
            avg(extract(epoch from (o.closed_at - o.created_at)) / 60) filter (
              where o.business_day between $2::date and $3::date and o.type = 'dine_in' and o.closed_at is not null
                and o.closed_at - o.created_at between interval '5 minutes' and interval '6 hours') as avg_minutes,
            (select count(*) from dining_tables t where t.outlet_id = ot.id and t.is_active)::int as tables,
            (select count(*) from business_days b where b.outlet_id = ot.id and b.day between $2::date and $3::date)::int as trading_days
       from outlets ot left join orders o on o.outlet_id = ot.id and o.status = 'paid' and o.business_day between $6::date and $3::date
      where ot.id = any($1::uuid[]) group by ot.id, ot.name, ot.outlet_no order by ot.outlet_no, ot.name`,
    [ids, cur.from, cur.to, prev.from, prev.to, ly.from, ly.to],
  )).rows;
  const byOutlet = byOutletRows.map((r) => {
    const sales = Number(r.sales);
    // Turnover: how many times each table was used per trading day.
    const turnover = r.tables && r.trading_days ? round2(r.dine_in_orders / (r.tables * r.trading_days)) : null;
    return {
      id: r.id, name: r.name, sales, orders: r.orders, avgBill: r.orders ? round2(sales / r.orders) : 0,
      prevSales: Number(r.prev_sales), lySales: Number(r.ly_sales), tables: r.tables, tradingDays: r.trading_days,
      dineInOrders: r.dine_in_orders, turnover, avgDiningMinutes: r.avg_minutes == null ? null : Math.round(Number(r.avg_minutes)),
    };
  });

  const range = `business_day between $2::date and $3::date`;
  const byChannel = (await tx.query(
    `select t.type,
            coalesce(sum(o.total) filter (where o.business_day between $2::date and $3::date), 0) as sales,
            count(o.id) filter (where o.business_day between $2::date and $3::date)::int as orders,
            coalesce(sum(o.total) filter (where o.business_day between $4::date and $5::date), 0) as prev_sales,
            coalesce(sum(o.total) filter (where o.business_day between $6::date and $7::date), 0) as ly_sales
       from (values ('dine_in'), ('takeaway'), ('delivery')) t(type)
       left join orders o on o.type = t.type and o.status = 'paid' and o.outlet_id = any($1::uuid[]) and o.business_day between $6::date and $3::date
      group by t.type order by sales desc`,
    [ids, cur.from, cur.to, prev.from, prev.to, ly.from, ly.to],
  )).rows.map((r) => ({ type: r.type, sales: Number(r.sales), orders: r.orders, prevSales: Number(r.prev_sales), lySales: Number(r.ly_sales) }));

  const bySource = (await tx.query(
    `select source, count(*)::int as orders, coalesce(sum(total), 0) as sales from orders
      where outlet_id = any($1::uuid[]) and status = 'paid' and ${range} group by source order by sales desc`,
    [ids, cur.from, cur.to],
  )).rows.map((r) => ({ source: r.source, orders: r.orders, sales: Number(r.sales) }));

  const byPayment = (await tx.query(
    `select m.method,
            coalesce(sum(x.amount) filter (where x.day between $2::date and $3::date), 0) as amount,
            count(x.id) filter (where x.day between $2::date and $3::date)::int as count,
            coalesce(sum(x.amount) filter (where x.day between $4::date and $5::date), 0) as prev_amount,
            coalesce(sum(x.amount) filter (where x.day between $6::date and $7::date), 0) as ly_amount
       from (values ('cash'), ('upi'), ('card'), ('online')) m(method)
       left join (select p.id, p.method, p.amount, o.business_day as day from payments p join orders o on o.id = p.order_id
                   where o.outlet_id = any($1::uuid[]) and p.status = 'captured' and o.business_day between $6::date and $3::date) x
              on x.method = m.method
      group by m.method order by amount desc`,
    [ids, cur.from, cur.to, prev.from, prev.to, ly.from, ly.to],
  )).rows.map((r) => ({ method: r.method, amount: Number(r.amount), count: r.count, prevAmount: Number(r.prev_amount), lyAmount: Number(r.ly_amount) }));

  // Dishes: by menu item, so a renamed dish stays one row. Revenue includes add-ons.
  const dishSales = `
    select oi.item_id,
           coalesce(sum(oi.qty) filter (where o.business_day between $2::date and $3::date), 0)::int as qty,
           coalesce(sum(oi.qty * (oi.unit_price + coalesce((select sum((a->>'price')::numeric) from jsonb_array_elements(oi.addons) a), 0)))
                    filter (where o.business_day between $2::date and $3::date), 0) as sales,
           coalesce(sum(oi.qty) filter (where o.business_day between $4::date and $5::date), 0)::int as prev_qty
      from order_items oi join orders o on o.id = oi.order_id
     where o.outlet_id = any($1::uuid[]) and o.status = 'paid' and oi.status <> 'void'
       and o.business_day between $4::date and $3::date
     group by oi.item_id`;
  const best = (await tx.query(
    `with s as (${dishSales}) select mi.name, s.qty, s.sales, s.prev_qty from s join menu_items mi on mi.id = s.item_id
      where s.qty > 0 order by s.sales desc, s.qty desc limit 10`,
    [ids, cur.from, cur.to, prev.from, prev.to],
  )).rows.map((r) => ({ name: r.name, qty: r.qty, sales: Number(r.sales), prevQty: r.prev_qty }));
  // Slowest: dishes on the menu for at least 7 days of the period that earned least (then sold fewest), including
  // those that sold none, and never one of the best sellers (an expensive dish sells fewer plates but earns well).
  const worst = (await tx.query(
    `with s as (${dishSales})
     select mi.name, coalesce(s.qty, 0) as qty, coalesce(s.sales, 0) as sales, c.name as category
       from menu_items mi left join menu_categories c on c.id = mi.category_id left join s on s.item_id = mi.id
      where mi.tenant_id = (select tenant_id from outlets where id = ($1::uuid[])[1]) and mi.is_active and mi.created_at < ($3::date + 1 - 7)
        and not (mi.name = any($6::text[]))
      order by coalesce(s.sales, 0) asc, coalesce(s.qty, 0) asc, mi.name limit 10`,
    [ids, cur.from, cur.to, prev.from, prev.to, best.map((d) => d.name)],
  )).rows.map((r) => ({ name: r.name, qty: Number(r.qty), sales: Number(r.sales), category: r.category }));

  const heatRows = (await tx.query(
    `select (extract(isodow from o.created_at at time zone ot.timezone)::int - 1) as dow,
            extract(hour from o.created_at at time zone ot.timezone)::int as hour,
            count(*)::int as orders, coalesce(sum(o.total), 0) as sales
       from orders o join outlets ot on ot.id = o.outlet_id
      where o.outlet_id = any($1::uuid[]) and o.status = 'paid' and o.${range}
      group by 1, 2`,
    [ids, cur.from, cur.to],
  )).rows;
  const heatmap = heatRows.map((r) => ({ dow: r.dow, hour: r.hour, orders: r.orders, sales: Number(r.sales) }));
  const byHour = Array.from({ length: 24 }, (_, h) => {
    const rows = heatmap.filter((x) => x.hour === h);
    return { hour: h, orders: rows.reduce((s, x) => s + x.orders, 0), sales: round2(rows.reduce((s, x) => s + x.sales, 0)) };
  });

  // Weekdays: by business day; the average is over the days of that weekday in the month (trading or not).
  const wdRows = (await tx.query(
    `select (extract(isodow from business_day)::int - 1) as dow, coalesce(sum(total), 0) as sales, count(*)::int as orders
       from orders where outlet_id = any($1::uuid[]) and status = 'paid' and ${range} group by 1`,
    [ids, cur.from, cur.to],
  )).rows;
  const byWeekday = Array.from({ length: 7 }, (_, dow) => {
    let days = 0;
    for (let d = 1; d <= p3.throughDay; d++) {
      const wd = (new Date(`${cur.from.slice(0, 8)}${String(d).padStart(2, "0")}T00:00:00Z`).getUTCDay() + 6) % 7;
      if (wd === dow) days++;
    }
    const r = wdRows.find((x) => x.dow === dow);
    const sales = Number(r?.sales ?? 0);
    return { dow, sales, orders: r?.orders ?? 0, days, avgSales: days ? round2(sales / days) : 0 };
  });

  return {
    month, periods, partial: p3.partial, throughDay: p3.throughDay, outlets, totals: { cur: tc, prev: tp, ly: tl }, daily, trend, byOutlet, byChannel, bySource, byPayment,
    bestDishes: best, worstDishes: worst, heatmap, byWeekday, byHour,
  };
}
