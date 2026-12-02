// Day close: cash shifts, cash-in / cash-out entries, counting and closing the business day, day reports.
import type { NextFunction, Request, Response } from "express";
import { Router } from "express";
import { z } from "zod";
import { withContext, type Tx } from "../db.ts";
import { assertOutlet, can, requireAuth, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { computeDayTotals, computeShiftExpected, ensureOpenDay, getOpenDay, listBlockingOrders } from "../lib/dayclose.ts";
import { requireFeature } from "../lib/entitlements.ts";
import { badRequest, conflict, forbidden, notFound, unauthorized } from "../lib/http.ts";
import type { Permission } from "@ros/shared";

export const dayRouter = Router();
dayRouter.use(requireAuth, requireTenantUser, requireFeature("day_close"));

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const money = z.number().min(0).max(10_000_000);

/** Passes when the caller holds at least one of the permissions. */
function requireAny(...perms: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) throw unauthorized();
    if (!perms.some((p) => can(req.auth!, p))) throw forbidden();
    next();
  };
}

/** Day columns with the business date as text (a plain date column would be shifted by time zones in JSON). */
const DAY_COLS = "id, tenant_id, outlet_id, day::text as day, status, opening_float, opened_at, opened_by, closed_at, closed_by, expected, counted, cash_expected, cash_counted, cash_difference, notes, reopened_count";

const outletQuery = z.object({ outletId: z.string().uuid() });

async function openShift(tx: Tx, dayId: string) {
  return (await tx.query("select * from cash_shifts where business_day_id = $1 and ended_at is null", [dayId])).rows[0] ?? null;
}

async function dayView(tx: Tx, day: { id: string; outlet_id: string }) {
  const shifts = (await tx.query("select * from cash_shifts where business_day_id = $1 order by started_at", [day.id])).rows;
  const entries = (await tx.query(
    `select e.*, u.name as created_by_name from cash_entries e left join users u on u.id = e.created_by
      where e.business_day_id = $1 order by e.created_at`,
    [day.id],
  )).rows;
  const totals = await computeDayTotals(tx, day.id);
  const shift = shifts.find((s) => !s.ended_at) ?? null;
  // What the drawer should hold right now for the running shift.
  const shiftExpected = shift ? await computeShiftExpected(tx, shift.id) : null;
  return { shifts, shift, shiftExpected, entries, totals };
}

/** The outlet's open day with its shift, cash entries, expected totals and anything blocking a close. */
dayRouter.get("/current", requireAny("cash.manage", "day.close"), async (req, res) => {
  const { outletId } = outletQuery.parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, outletId);
  const data = await withContext(auth.db, async (tx) => {
    const outlet = (await tx.query("select id, name, code from outlets where id = $1", [outletId])).rows[0];
    const open = await getOpenDay(tx, outletId);
    if (!open) return { outlet, day: null };
    const day = (await tx.query(`select ${DAY_COLS} from business_days where id = $1`, [open.id])).rows[0];
    return { outlet, day, ...(await dayView(tx, day)), blocking: await listBlockingOrders(tx, outletId) };
  });
  res.json(data);
});

/** Starts a cashier's shift with the cash already in the drawer. The first shift sets the day's opening float. */
dayRouter.post("/shifts", requireAny("cash.manage"), async (req, res) => {
  const input = outletQuery.extend({ cashierName: z.string().trim().min(1).max(80).optional(), openingFloat: money }).parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const shift = await withContext(auth.db, async (tx) => {
    const day = await ensureOpenDay(tx, input.outletId);
    if (await openShift(tx, day.id)) throw conflict("A shift is already running. Hand over or close the day first.");
    const first = !(await tx.query("select 1 from cash_shifts where business_day_id = $1 limit 1", [day.id])).rows[0];
    const created = (await tx.query(
      `insert into cash_shifts (tenant_id, outlet_id, business_day_id, cashier_name, opening_float, started_by)
       values ($1,$2,$3,$4,$5,$6) returning *`,
      [auth.tenantId, input.outletId, day.id, input.cashierName ?? auth.name, input.openingFloat, auth.id],
    )).rows[0];
    if (first) await tx.query("update business_days set opening_float = $2, opened_by = $3 where id = $1", [day.id, input.openingFloat, auth.id]);
    await audit(tx, req, { action: "day.shift_start", entity: "cash_shift", entityId: created.id, outletId: input.outletId,
      meta: { cashier: created.cashier_name, openingFloat: input.openingFloat } });
    return created;
  });
  res.status(201).json({ shift });
});

/** Cash moved in or out of the drawer outside of sales (petty cash, bank drop, change top-up). */
dayRouter.post("/cash-entries", requireAny("cash.manage"), async (req, res) => {
  const input = outletQuery.extend({ kind: z.enum(["in", "out"]), amount: z.number().positive().max(10_000_000), reason: z.string().trim().min(2).max(200) }).parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const entry = await withContext(auth.db, async (tx) => {
    const day = await getOpenDay(tx, input.outletId);
    if (!day) throw conflict("No business day is open. Start a shift first.");
    const shift = await openShift(tx, day.id);
    if (!shift) throw conflict("Start a shift before recording cash in or out.");
    const created = (await tx.query(
      `insert into cash_entries (tenant_id, outlet_id, business_day_id, shift_id, kind, amount, reason, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
      [auth.tenantId, input.outletId, day.id, shift.id, input.kind, round2(input.amount), input.reason, auth.id],
    )).rows[0];
    await audit(tx, req, { action: "day.cash_entry", entity: "cash_entry", entityId: created.id, outletId: input.outletId,
      meta: { kind: input.kind, amount: created.amount, reason: input.reason } });
    return created;
  });
  res.status(201).json({ entry });
});

/** Counts the drawer, ends the running shift and starts the next cashier's shift with the counted cash as its float. */
dayRouter.post("/handover", requireAny("cash.manage"), async (req, res) => {
  const input = outletQuery.extend({
    countedCash: money,
    nextCashierName: z.string().trim().min(1).max(80),
    notes: z.string().trim().max(300).optional(),
  }).parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const result = await withContext(auth.db, async (tx) => {
    const day = await getOpenDay(tx, input.outletId);
    if (!day) throw conflict("No business day is open.");
    const shift = await openShift(tx, day.id);
    if (!shift) throw conflict("No shift is running.");
    const expected = await computeShiftExpected(tx, shift.id);
    const difference = round2(input.countedCash - expected);
    const ended = (await tx.query(
      `update cash_shifts set ended_at = now(), ended_by = $2, expected_cash = $3, counted_cash = $4, difference = $5,
              handed_over_to = $6, notes = $7 where id = $1 returning *`,
      [shift.id, auth.id, expected, input.countedCash, difference, input.nextCashierName, input.notes ?? null],
    )).rows[0];
    const next = (await tx.query(
      `insert into cash_shifts (tenant_id, outlet_id, business_day_id, cashier_name, opening_float, started_by)
       values ($1,$2,$3,$4,$5,$6) returning *`,
      [auth.tenantId, input.outletId, day.id, input.nextCashierName, input.countedCash, auth.id],
    )).rows[0];
    await audit(tx, req, { action: "day.handover", entity: "cash_shift", entityId: shift.id, outletId: input.outletId,
      meta: { from: shift.cashier_name, to: input.nextCashierName, expected, counted: input.countedCash, difference } });
    return { ended, next };
  });
  res.json(result);
});

const closeSchema = outletQuery.extend({
  /** What was physically counted. Cash is required; UPI and card are optional (compared with terminal and bank slips). */
  counted: z.object({ cash: money, upi: money.optional(), card: money.optional() }),
  notes: z.string().trim().max(500).optional(),
});

/** Counts the drawer and closes the business day. Refused while bills are still running. */
dayRouter.post("/close", requireAny("day.close"), async (req, res) => {
  const input = closeSchema.parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const outcome = await withContext(auth.db, async (tx) => {
    const open = await getOpenDay(tx, input.outletId);
    if (!open) throw conflict("There is no open business day to close.");
    await tx.query("select 1 from business_days where id = $1 for update", [open.id]);
    const blocking = await listBlockingOrders(tx, input.outletId);
    if (blocking.length) return { blocking, day: null, totals: null };

    const totals = await computeDayTotals(tx, open.id);
    // The running shift ends with the final count.
    const shift = await openShift(tx, open.id);
    if (shift) {
      const expected = await computeShiftExpected(tx, shift.id);
      await tx.query(
        `update cash_shifts set ended_at = now(), ended_by = $2, expected_cash = $3, counted_cash = $4, difference = $5 where id = $1`,
        [shift.id, auth.id, expected, input.counted.cash, round2(input.counted.cash - expected)],
      );
    }
    const difference = round2(input.counted.cash - totals.cashExpected);
    const closed = (await tx.query(
      `update business_days set status = 'closed', closed_at = now(), closed_by = $2, expected = $3, counted = $4,
              cash_expected = $5, cash_counted = $6, cash_difference = $7, notes = $8 where id = $1 returning ${DAY_COLS}`,
      [open.id, auth.id, JSON.stringify(totals.byMethod), JSON.stringify(input.counted), totals.cashExpected, input.counted.cash, difference, input.notes ?? null],
    )).rows[0];
    await audit(tx, req, { action: "day.close", entity: "business_day", entityId: open.id, outletId: input.outletId,
      meta: { day: open.day, cashExpected: totals.cashExpected, cashCounted: input.counted.cash, difference } });
    return { blocking: null, day: closed, totals };
  });
  if (outcome.blocking) {
    const { blocking } = outcome;
    return res.status(409).json({
      error: `${blocking.length} bill${blocking.length === 1 ? " is" : "s are"} still running. Settle or cancel them before closing the day.`,
      code: "blocking_orders",
      blocking,
    });
  }
  res.json({ day: outcome.day, totals: outcome.totals });
});

/** Owner only: reopens the latest closed day. Needs a reason and is audited. */
dayRouter.post("/:id/reopen", requireAny("day.reopen"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { reason } = z.object({ reason: z.string().trim().min(3).max(200) }).parse(req.body);
  const auth = req.auth!;
  const day = await withContext(auth.db, async (tx) => {
    const d = (await tx.query(`select ${DAY_COLS} from business_days where id = $1 for update`, [id])).rows[0];
    if (!d) throw notFound("Business day not found");
    assertOutlet(auth, d.outlet_id);
    if (d.status !== "closed") throw conflict("This day is already open.");
    if (await getOpenDay(tx, d.outlet_id)) throw conflict("Another business day is open. Close it before reopening this one.");
    const latest = (await tx.query("select max(day)::text as day from business_days where outlet_id = $1", [d.outlet_id])).rows[0].day;
    const dayText = d.day as string;
    if (latest !== dayText) throw badRequest("Only the most recent business day can be reopened.");
    const reopened = (await tx.query(
      `update business_days set status = 'open', closed_at = null, closed_by = null, reopened_count = reopened_count + 1 where id = $1 returning ${DAY_COLS}`,
      [id],
    )).rows[0];
    await audit(tx, req, { action: "day.reopen", entity: "business_day", entityId: id, outletId: d.outlet_id, meta: { day: dayText, reason } });
    return reopened;
  });
  res.json({ day });
});

/** Closed and open days for an outlet, newest first. */
dayRouter.get("/", requireAny("day.close", "reports.view"), async (req, res) => {
  const q = outletQuery.extend({ limit: z.coerce.number().int().min(1).max(100).default(30) }).parse(req.query);
  const auth = req.auth!;
  assertOutlet(auth, q.outletId);
  const days = await withContext(auth.db, async (tx) =>
    (await tx.query(
      `select b.id, b.day::text as day, b.status, b.opened_at, b.closed_at, b.opening_float, b.cash_expected, b.cash_counted, b.cash_difference,
              b.reopened_count, u.name as closed_by_name,
              (select count(*) from orders o where o.outlet_id = b.outlet_id and o.business_day = b.day and o.status = 'paid')::int as orders,
              (select coalesce(sum(o.total), 0) from orders o where o.outlet_id = b.outlet_id and o.business_day = b.day and o.status = 'paid') as sales
         from business_days b left join users u on u.id = b.closed_by
        where b.outlet_id = $1 order by b.day desc limit $2`,
      [q.outletId, q.limit],
    )).rows);
  res.json({ days });
});

/** The day-end report: sales, tax, payment methods, discounts, voids, cash count, shifts and cash entries. */
dayRouter.get("/:id/report", requireAny("day.close", "reports.view"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const report = await withContext(auth.db, async (tx) => {
    const day = (await tx.query(
      `select b.*, b.day::text as day_text, o.name as outlet_name, o.code as outlet_code, t.name as tenant_name,
              cu.name as closed_by_name
         from business_days b join outlets o on o.id = b.outlet_id join tenants t on t.id = b.tenant_id
         left join users cu on cu.id = b.closed_by where b.id = $1`,
      [id],
    )).rows[0];
    if (!day) throw notFound("Business day not found");
    assertOutlet(auth, day.outlet_id);
    const scope = [day.outlet_id, day.day_text];
    const sales = (await tx.query(
      `select count(*) filter (where status = 'paid')::int as orders,
              coalesce(sum(subtotal) filter (where status = 'paid'), 0) as gross_sales,
              coalesce(sum(discount) filter (where status = 'paid'), 0) as discounts,
              coalesce(sum(service_charge) filter (where status = 'paid'), 0) as service_charge,
              coalesce(sum(tax_total) filter (where status = 'paid'), 0) as tax,
              coalesce(sum(round_off) filter (where status = 'paid'), 0) as round_off,
              coalesce(sum(total) filter (where status = 'paid'), 0) as net_sales,
              coalesce(sum(tip_total) filter (where status = 'paid'), 0) as tips,
              count(*) filter (where status = 'cancelled')::int as cancelled
         from orders where outlet_id = $1 and business_day = $2::date`,
      scope,
    )).rows[0];
    const byType = (await tx.query(
      `select type, source, count(*)::int as orders, sum(total) as sales from orders
        where outlet_id = $1 and business_day = $2::date and status = 'paid' group by type, source order by sales desc`,
      scope,
    )).rows;
    const voids = (await tx.query(
      `select oi.name, oi.qty, oi.void_reason, u.name as voided_by
         from order_items oi join orders o on o.id = oi.order_id left join users u on u.id = oi.voided_by
        where o.outlet_id = $1 and o.business_day = $2::date and oi.status = 'void' and oi.kot_id is not null order by oi.updated_at`,
      scope,
    )).rows;
    const lateAfterClose = (await tx.query(
      `select count(*)::int as n from audit_logs where outlet_id = $1 and action = 'order.payment_after_day_close' and created_at >= $2`,
      [day.outlet_id, day.closed_at ?? day.opened_at],
    )).rows[0].n;
    // Closed days show the totals frozen at close; open days show the live figures.
    const live = await computeDayTotals(tx, day.id);
    const view = await dayView(tx, day);
    const { day_text, ...rest } = day;
    return {
      day: { ...rest, day: day_text },
      sales, byType, voids,
      totals: live,
      frozen: day.status === "closed" ? { expected: day.expected, counted: day.counted } : null,
      shifts: view.shifts,
      entries: view.entries,
      paymentsAfterClose: lateAfterClose,
    };
  });
  res.json(report);
});
