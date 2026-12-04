// Business days, cash shifts and the day-close arithmetic.
// One business day is open per outlet at a time. It opens with the first order and stays open past
// midnight until it is closed. A closed day takes no new bills or payments.
import type { Tx } from "../db.ts";
import { conflict, notFound } from "./http.ts";

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export const PAYMENT_METHODS = ["cash", "upi", "card", "online"] as const;
export type MethodTotals = Record<(typeof PAYMENT_METHODS)[number], number>;

export interface OpenDay {
  id: string;
  /** Business date as YYYY-MM-DD. */
  day: string;
}

/**
 * The outlet's open business day, or null when none is open. Does not create one.
 * With `share`, the day row is share-locked until the transaction ends, so closing the day (which takes
 * an exclusive lock) waits for orders still being created, and orders wait for a close in progress.
 */
export async function getOpenDay(tx: Tx, outletId: string, share = false): Promise<OpenDay | null> {
  const row = (await tx.query<OpenDay>(
    `select id, day::text as day from business_days where outlet_id = $1 and status = 'open'${share ? " for share" : ""}`,
    [outletId],
  )).rows[0];
  return row ?? null;
}

/** Whole days between the open business day and today's date at the outlet; 0 or less means it is current. */
export async function staleDaysOf(tx: Tx, outletId: string): Promise<number> {
  const row = (await tx.query<{ n: number }>(
    `select ((now() at time zone o.timezone)::date - b.day)::int as n
       from business_days b join outlets o on o.id = b.outlet_id where b.outlet_id = $1 and b.status = 'open'`,
    [outletId],
  )).rows[0];
  return Math.max(0, row?.n ?? 0);
}

/**
 * The open business day for new orders, opening one if there is none (the outlet's calendar date).
 * If today's date was already closed, the day stays closed until the owner reopens it or the date changes.
 */
export async function ensureOpenDay(tx: Tx, outletId: string): Promise<OpenDay> {
  const existing = await getOpenDay(tx, outletId, true);
  if (existing) return existing;

  // Two first orders at the same moment must not both try to open a day.
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`day:${outletId}`]);
  const again = await getOpenDay(tx, outletId, true);
  if (again) return again;

  const today = (await tx.query<{ tenant_id: string; day: string; closed: boolean }>(
    `select o.tenant_id, (now() at time zone o.timezone)::date::text as day,
            exists (select 1 from business_days b where b.outlet_id = o.id and b.day = (now() at time zone o.timezone)::date) as closed
       from outlets o where o.id = $1`,
    [outletId],
  )).rows[0];
  if (!today) throw notFound("Outlet not found");
  if (today.closed) {
    throw conflict(`Today's business day (${today.day}) is already closed. The owner can reopen it, or a new day opens tomorrow.`);
  }
  const opened = (await tx.query<OpenDay>(
    "insert into business_days (tenant_id, outlet_id, day) values ($1, $2, $3::date) returning id, day::text as day",
    [today.tenant_id, outletId, today.day],
  )).rows[0];
  return opened;
}

/** Refuses changes to an order whose business day has been closed. Orders from before day close existed pass. */
export async function assertOrderDayOpen(tx: Tx, orderId: string) {
  const row = (await tx.query<{ day: string }>(
    `select b.day::text as day from orders o
       join business_days b on b.outlet_id = o.outlet_id and b.day = o.business_day
      where o.id = $1 and b.status = 'closed'`,
    [orderId],
  )).rows[0];
  if (row) throw conflict(`The business day ${row.day} is closed, so this bill can no longer change. The owner can reopen the day.`);
}

export interface BlockingOrder {
  id: string;
  order_no: number;
  status: string;
  type: string;
  table_name: string | null;
  total: string;
  reason: "unsettled" | "online_payment_in_progress";
}

/** What stops a day from closing: bills still running, and online payments still in progress. */
export async function listBlockingOrders(tx: Tx, outletId: string): Promise<BlockingOrder[]> {
  const { rows } = await tx.query<BlockingOrder>(
    `select o.id, o.order_no, o.status, o.type, t.name as table_name, o.total::text,
            case when o.status in ('open', 'billed') then 'unsettled' else 'online_payment_in_progress' end as reason
       from orders o left join dining_tables t on t.id = o.table_id
      where o.outlet_id = $1
        and (o.status in ('open', 'billed')
             or exists (select 1 from payments p where p.order_id = o.id and p.status = 'pending' and p.created_at > now() - interval '15 minutes'))
      order by o.created_at`,
    [outletId],
  );
  return rows;
}

export interface DayTotals {
  byMethod: MethodTotals;
  orders: number;
  cashIn: number;
  cashOut: number;
  openingFloat: number;
  /** Opening float + cash payments + cash in - cash out. */
  cashExpected: number;
}

const emptyMethods = (): MethodTotals => ({ cash: 0, upi: 0, card: 0, online: 0 });

/** Money the system expects for one business day, per payment method. Only captured payments count. */
export async function computeDayTotals(tx: Tx, dayId: string): Promise<DayTotals> {
  const day = (await tx.query<{ outlet_id: string; day: string; opening_float: string }>(
    "select outlet_id, day::text as day, opening_float from business_days where id = $1",
    [dayId],
  )).rows[0];
  if (!day) throw notFound("Business day not found");

  const byMethod = emptyMethods();
  const methods = (await tx.query<{ method: keyof MethodTotals; amount: string }>(
    `select p.method, coalesce(sum(p.amount), 0) as amount
       from payments p join orders o on o.id = p.order_id
      where o.outlet_id = $1 and o.business_day = $2::date and p.status = 'captured'
      group by p.method`,
    [day.outlet_id, day.day],
  )).rows;
  for (const m of methods) if (m.method in byMethod) byMethod[m.method] = round2(Number(m.amount));

  const orders = (await tx.query<{ n: number }>(
    "select count(*)::int as n from orders where outlet_id = $1 and business_day = $2::date and status = 'paid'",
    [day.outlet_id, day.day],
  )).rows[0].n;

  const entries = (await tx.query<{ kind: "in" | "out"; amount: string }>(
    "select kind, coalesce(sum(amount), 0) as amount from cash_entries where business_day_id = $1 group by kind",
    [dayId],
  )).rows;
  const cashIn = round2(Number(entries.find((e) => e.kind === "in")?.amount ?? 0));
  const cashOut = round2(Number(entries.find((e) => e.kind === "out")?.amount ?? 0));
  const openingFloat = round2(Number(day.opening_float));

  return { byMethod, orders, cashIn, cashOut, openingFloat, cashExpected: round2(openingFloat + byMethod.cash + cashIn - cashOut) };
}

/** Cash the drawer should hold for one shift: its float, cash payments taken during it, and its cash entries. */
export async function computeShiftExpected(tx: Tx, shiftId: string): Promise<number> {
  // The first shift of a day also covers all cash taken before anyone started a shift (no lower time limit),
  // so nothing falls between shifts. Later shifts start at their own start time.
  const shift = (await tx.query<{ outlet_id: string; business_day_id: string; opening_float: string; started_at: Date | null; ended_at: Date | null }>(
    `select s.outlet_id, s.business_day_id, s.opening_float, s.ended_at,
            case when exists (select 1 from cash_shifts e where e.business_day_id = s.business_day_id and e.started_at < s.started_at)
                 then s.started_at else null end as started_at
       from cash_shifts s where s.id = $1`,
    [shiftId],
  )).rows[0];
  if (!shift) throw notFound("Shift not found");
  const cash = (await tx.query<{ amount: string }>(
    `select coalesce(sum(p.amount), 0) as amount
       from payments p join orders o on o.id = p.order_id
       join business_days b on b.outlet_id = o.outlet_id and b.day = o.business_day
      where b.id = $1 and p.method = 'cash' and p.status = 'captured'
        and p.created_at >= coalesce($2::timestamptz, '-infinity'::timestamptz) and p.created_at <= coalesce($3::timestamptz, now())`,
    [shift.business_day_id, shift.started_at, shift.ended_at],
  )).rows[0];
  const entries = (await tx.query<{ net: string }>(
    "select coalesce(sum(case when kind = 'in' then amount else -amount end), 0) as net from cash_entries where shift_id = $1",
    [shiftId],
  )).rows[0];
  return round2(Number(shift.opening_float) + Number(cash.amount) + Number(entries.net));
}
