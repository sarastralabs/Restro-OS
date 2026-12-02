// Basic sales reports for owners and managers.
import { Router } from "express";
import { z } from "zod";
import { withContext } from "../db.ts";
import { assertOutlet, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { badRequest } from "../lib/http.ts";

export const reportsRouter = Router();
reportsRouter.use(requireAuth, requireTenantUser, requirePermission("reports.view"));

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

reportsRouter.get("/summary", async (req, res) => {
  const auth = req.auth!;
  const q = z.object({ outletId: z.string().uuid().optional(), from: date, to: date }).parse(req.query);
  if (q.from > q.to) throw badRequest("'from' must be before 'to'");
  if (q.outletId) assertOutlet(auth, q.outletId);
  const outletIds = q.outletId ? [q.outletId] : auth.outletIds;
  const params = [outletIds, q.from, q.to];
  // Sales are counted on paid orders by business day.
  const scope = `o.outlet_id = any($1::uuid[]) and o.business_day between $2::date and $3::date`;

  const data = await withContext(auth.db, async (tx) => {
    const totals = (await tx.query(
      `select count(*) filter (where status = 'paid')::int as orders,
              coalesce(sum(total) filter (where status = 'paid'), 0) as net_sales,
              coalesce(sum(subtotal) filter (where status = 'paid'), 0) as gross_sales,
              coalesce(sum(discount) filter (where status = 'paid'), 0) as discounts,
              coalesce(sum(tax_total) filter (where status = 'paid'), 0) as tax,
              coalesce(sum(service_charge) filter (where status = 'paid'), 0) as service_charge,
              coalesce(sum(tip_total) filter (where status = 'paid'), 0) as tips,
              coalesce(sum(guests) filter (where status = 'paid'), 0)::int as guests,
              count(*) filter (where status = 'cancelled')::int as cancelled,
              count(*) filter (where status in ('open', 'billed'))::int as running
         from orders o where ${scope}`,
      params,
    )).rows[0];
    const byPayment = (await tx.query(
      `select p.method, count(*)::int as count, sum(p.amount) as amount
         from payments p join orders o on o.id = p.order_id
        where ${scope} and p.status = 'captured' group by p.method order by amount desc`,
      params,
    )).rows;
    const byType = (await tx.query(
      `select type, source, count(*)::int as orders, sum(total) as sales from orders o
        where ${scope} and status = 'paid' group by type, source order by sales desc`,
      params,
    )).rows;
    const topItems = (await tx.query(
      `select oi.name, sum(oi.qty)::int as qty, sum(oi.qty * oi.unit_price) as sales
         from order_items oi join orders o on o.id = oi.order_id
        where ${scope} and o.status = 'paid' and oi.status <> 'void'
        group by oi.name order by qty desc limit 10`,
      params,
    )).rows;
    const byHour = (await tx.query(
      `select extract(hour from o.created_at at time zone ot.timezone)::int as hour, count(*)::int as orders, sum(o.total) as sales
         from orders o join outlets ot on ot.id = o.outlet_id
        where ${scope} and o.status = 'paid' group by 1 order by 1`,
      params,
    )).rows;
    const byOutlet = (await tx.query(
      `select ot.name, count(*)::int as orders, sum(o.total) as sales
         from orders o join outlets ot on ot.id = o.outlet_id
        where ${scope} and o.status = 'paid' group by ot.name order by sales desc`,
      params,
    )).rows;
    const voids = (await tx.query(
      `select oi.name, oi.qty, oi.void_reason, u.name as voided_by, oi.updated_at
         from order_items oi join orders o on o.id = oi.order_id left join users u on u.id = oi.voided_by
        where ${scope} and oi.status = 'void' and oi.kot_id is not null order by oi.updated_at desc limit 20`,
      params,
    )).rows;
    // Upsells: lines added from a "goes well with" suggestion, on paid orders.
    const upsell = (await tx.query(
      `select count(*)::int as lines, coalesce(sum(oi.qty), 0)::int as qty, coalesce(sum(oi.qty * oi.unit_price), 0) as sales,
              count(distinct o.id)::int as orders
         from order_items oi join orders o on o.id = oi.order_id
        where ${scope} and o.status = 'paid' and oi.status <> 'void' and oi.upsell_of is not null`,
      params,
    )).rows[0];
    const topUpsells = (await tx.query(
      `select oi.name, src.name as suggested_with, sum(oi.qty)::int as qty, sum(oi.qty * oi.unit_price) as sales
         from order_items oi join orders o on o.id = oi.order_id left join menu_items src on src.id = oi.upsell_of
        where ${scope} and o.status = 'paid' and oi.status <> 'void' and oi.upsell_of is not null
        group by oi.name, src.name order by qty desc limit 10`,
      params,
    )).rows;
    return { totals, byPayment, byType, topItems, byHour, byOutlet, voids, upsell: { ...upsell, top: topUpsells } };
  });
  res.json(data);
});
