// Staff calculations shared by attendance, tips and payroll, so they always agree.
// - A shift of work belongs to the day it starts, in the outlet's time zone.
// - Overtime: hours past the daily threshold (default 9) on a day, paid at the multiplier (default 2x).
// - Tips: the outlet's tips for a period, shared by hours worked x the role's weight. Shares are rounded to the
//   paisa and the remainder goes to the largest shares, so they always add up to the pool exactly.
import type { Tx } from "../db.ts";

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface StaffSettings { overtimeAfterHours: number; overtimeMultiplier: number; tipWeights: Record<string, number> }
export const DEFAULT_SETTINGS: StaffSettings = { overtimeAfterHours: 9, overtimeMultiplier: 2, tipWeights: { waiter: 1, cashier: 0.5, kitchen: 0.5, manager: 0 } };

export async function loadSettings(tx: Tx, tenantId: string): Promise<StaffSettings> {
  const r = (await tx.query("select overtime_after_hours, overtime_multiplier, tip_weights from staff_settings where tenant_id = $1", [tenantId])).rows[0];
  if (!r) return DEFAULT_SETTINGS;
  return { overtimeAfterHours: Number(r.overtime_after_hours), overtimeMultiplier: Number(r.overtime_multiplier), tipWeights: { ...DEFAULT_SETTINGS.tipWeights, ...r.tip_weights } };
}

export interface WorkedDay { userId: string; day: string; hours: number }

/** Closed time entries per person and day (the day it started, in the outlet's time zone), within [from, to]. */
export async function workedDays(tx: Tx, outletIds: string[], from: string, to: string): Promise<WorkedDay[]> {
  const rows = (await tx.query<{ user_id: string; day: string; hours: string }>(
    `select e.user_id, (e.clock_in at time zone o.timezone)::date::text as day,
            sum(extract(epoch from (e.clock_out - e.clock_in)) / 3600) as hours
       from time_entries e join outlets o on o.id = e.outlet_id
      where e.outlet_id = any($1::uuid[]) and e.clock_out is not null
        and (e.clock_in at time zone o.timezone)::date between $2::date and $3::date
      group by 1, 2`,
    [outletIds, from, to],
  )).rows;
  return rows.map((r) => ({ userId: r.user_id, day: r.day, hours: round2(Number(r.hours)) }));
}

/** Regular and overtime hours from worked days: overtime is each day's hours past the threshold. */
export function splitOvertime(days: WorkedDay[], threshold: number) {
  const out = new Map<string, { days: number; hours: number; regular: number; overtime: number }>();
  for (const d of days) {
    const t = out.get(d.userId) ?? { days: 0, hours: 0, regular: 0, overtime: 0 };
    t.days += 1;
    t.hours = round2(t.hours + d.hours);
    t.regular = round2(t.regular + Math.min(d.hours, threshold));
    t.overtime = round2(t.overtime + Math.max(0, d.hours - threshold));
    out.set(d.userId, t);
  }
  return out;
}

export interface TipShare { userId: string; name: string; role: string; hours: number; weight: number; amount: number }

/**
 * Shares a tip total by weighted hours (hours x the role's weight). Rounded to the paisa; the rounding remainder
 * goes to the largest shares first, so the shares add up to the total exactly.
 */
export function shareTips(total: number, people: { userId: string; name: string; role: string; hours: number }[], weights: Record<string, number>): TipShare[] {
  const rows = people.map((p) => ({ ...p, weight: weights[p.role] ?? 0 })).filter((p) => p.hours > 0 && p.weight > 0);
  const points = rows.reduce((s, p) => s + p.hours * p.weight, 0);
  if (!points || total <= 0) return rows.map((p) => ({ ...p, amount: 0 }));
  const paise = Math.round(total * 100);
  const exact = rows.map((p) => (paise * p.hours * p.weight) / points);
  const floor = exact.map(Math.floor);
  let left = paise - floor.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => [v - Math.floor(v), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (left <= 0) break; floor[i] += 1; left--; }
  return rows.map((p, i) => ({ ...p, amount: floor[i] / 100 }));
}

/** Leave days (approved) per person overlapping [from, to]; half days count 0.5. Paid and unpaid apart. */
export async function leaveDays(tx: Tx, userIds: string[], from: string, to: string) {
  const rows = (await tx.query<{ user_id: string; kind: string; days: string }>(
    `select user_id, kind,
            sum(case when half_day then 0.5 else (least(to_day, $3::date) - greatest(from_day, $2::date) + 1) end) as days
       from leave_requests
      where user_id = any($1::uuid[]) and status = 'approved' and from_day <= $3::date and to_day >= $2::date
      group by 1, 2`,
    [userIds, from, to],
  )).rows;
  const out = new Map<string, { paid: number; unpaid: number }>();
  for (const r of rows) {
    const t = out.get(r.user_id) ?? { paid: 0, unpaid: 0 };
    if (r.kind === "unpaid") t.unpaid += Number(r.days); else t.paid += Number(r.days);
    out.set(r.user_id, t);
  }
  return out;
}

/** The outlet's people who can work shifts: active staff (not the outlet's counter or kitchen PIN accounts). */
export async function outletPeople(tx: Tx, outletId: string) {
  return (await tx.query<{ id: string; name: string; role: string; staff_code: string | null; hourly_rate: string | null; has_pin: boolean }>(
    `select u.id, u.name, u.role, u.staff_code, u.hourly_rate, (u.pin_lookup is not null) as has_pin
       from users u
      where u.is_active and u.tenant_id = (select tenant_id from outlets where id = $1)
        and u.counter_outlet_id is null and u.kitchen_outlet_id is null and u.role <> 'owner'
        and exists (select 1 from user_outlets uo where uo.user_id = u.id and uo.outlet_id = $1)
      order by case u.role when 'manager' then 0 when 'cashier' then 1 when 'waiter' then 2 else 3 end, u.name`,
    [outletId],
  )).rows;
}
