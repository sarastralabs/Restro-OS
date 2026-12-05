// Dine-in, takeaway and delivery orders from POS and waiter devices: items, KOTs, billing, payments.
import { Router } from "express";
import { z } from "zod";
import { withContext, type Tx } from "../db.ts";
import { assertOutlet, can, requireAuth, requirePermission, requireTenantUser, type AuthContext } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { assertOrderDayOpen } from "../lib/dayclose.ts";
import { badRequest, conflict, forbidden, notFound } from "../lib/http.ts";
import {
  billOrder, getOrderDetail, hasPendingOnlinePayment, insertLines, nextCounter, priceLines, recalcOrder, round2, sendToKitchen,
} from "../lib/orders.ts";
import { queueBill, queueVoids } from "../lib/printing.ts";
import { publish } from "../realtime.ts";
import { hasKitchenScreen } from "./kds.ts";

export const ordersRouter = Router();
ordersRouter.use(requireAuth, requireTenantUser);

export const lineSchema = z.object({
  itemId: z.string().uuid(),
  variantId: z.string().uuid().optional(),
  addonIds: z.array(z.string().uuid()).max(20).optional(),
  qty: z.number().int().min(1).max(99),
  notes: z.string().trim().max(200).optional(),
  upsellOf: z.string().uuid().optional(),
  combo: z.array(z.object({ groupId: z.string().uuid(), itemIds: z.array(z.string().uuid()).max(10) })).max(10).optional(),
});

async function lockOrder(tx: Tx, auth: AuthContext, id: string) {
  const order = (await tx.query("select * from orders where id = $1 for update", [id])).rows[0];
  if (!order) throw notFound("Order not found");
  assertOutlet(auth, order.outlet_id);
  // Every change to an order goes through here, so a closed business day takes no new bills, items or payments.
  await assertOrderDayOpen(tx, id);
  return order;
}

function assertOpen(order: { status: string }) {
  if (order.status === "paid" || order.status === "cancelled") throw conflict("This order is already closed");
}

const sourceFor = (auth: AuthContext) => (auth.role === "waiter" ? "waiter" : "pos") as "waiter" | "pos";



/** Live floor: tables with their running order, open takeaway/delivery orders, open guest requests. */
ordersRouter.get("/floor", requirePermission("orders.take"), async (req, res) => {
  const outletId = z.string().uuid().parse(req.query.outletId);
  const auth = req.auth!;
  assertOutlet(auth, outletId);
  const data = await withContext(auth.db, async (tx) => {
    const tables = (await tx.query(
      `select t.id, t.name, t.area, t.seats, t.qr_token,
              o.id as order_id, o.order_no, o.status as order_status, o.total, o.guests, o.created_at as order_started,
              w.name as waiter_name,
              exists (select 1 from service_requests r where r.table_id = t.id and r.type = 'bill' and r.status = 'open') as bill_requested,
              (select count(*) from order_items oi where oi.order_id = o.id and oi.status in ('new', 'preparing'))::int as kitchen_items,
              (select count(*) from order_items oi where oi.order_id = o.id and oi.status = 'preparing')::int as cooking_items,
              (select count(*) from order_items oi where oi.order_id = o.id and oi.status = 'ready')::int as ready_items,
              (select count(*) from order_items oi where oi.order_id = o.id and oi.status = 'served')::int as served_items
         from dining_tables t
         left join orders o on o.table_id = t.id and o.status in ('open', 'billed')
         left join users w on w.id = o.waiter_id
        where t.outlet_id = $1 and t.is_active
        order by t.area, t.sort_order, t.name`,
      [outletId],
    )).rows;
    const counter = (await tx.query(
      `select o.id, o.order_no, o.type, o.status, o.total, o.customer_name, o.created_at,
              (select count(*) from order_items oi where oi.order_id = o.id and oi.status in ('new', 'preparing'))::int as kitchen_items,
              (select count(*) from order_items oi where oi.order_id = o.id and oi.status = 'preparing')::int as cooking_items,
              (select count(*) from order_items oi where oi.order_id = o.id and oi.status = 'ready')::int as ready_items,
              (select count(*) from order_items oi where oi.order_id = o.id and oi.status = 'served')::int as served_items
         from orders o where o.outlet_id = $1 and o.table_id is null and o.status in ('open', 'billed')
        order by o.created_at`,
      [outletId],
    )).rows;
    const requests = (await tx.query(
      `select r.id, r.type, r.created_at, r.table_id, t.name as table_name
         from service_requests r join dining_tables t on t.id = r.table_id
        where r.outlet_id = $1 and r.status = 'open' order by r.created_at`,
      [outletId],
    )).rows;
    const outlet = (await tx.query("select id, name, code, service_charge_pct, kitchen_screen from outlets where id = $1", [outletId])).rows[0];
    // The kitchen screen counts only while the plan includes it.
    outlet.kitchen_screen = !!outlet.kitchen_screen && !!auth.entitlements?.features.kitchen_display;
    return { outlet, tables, counter, requests };
  });
  res.json(data);
});

ordersRouter.get("/:id", requirePermission("orders.take"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const order = await withContext(auth.db, (tx) => getOrderDetail(tx, id));
  if (!order) throw notFound("Order not found");
  assertOutlet(auth, order.outlet_id);
  res.json({ order });
});

const createSchema = z.object({
  outletId: z.string().uuid(),
  type: z.enum(["dine_in", "takeaway", "delivery"]),
  tableId: z.string().uuid().optional(),
  guests: z.number().int().min(1).max(50).optional(),
  customerName: z.string().trim().max(80).optional(),
  customerPhone: z.string().trim().max(20).optional(),
  notes: z.string().trim().max(300).optional(),
  items: z.array(lineSchema).max(100).default([]),
}).refine((v) => (v.type === "dine_in") === !!v.tableId, "Dine-in orders need a table; takeaway and delivery do not");

ordersRouter.post("/", requirePermission("orders.take"), async (req, res) => {
  const input = createSchema.parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const order = await withContext(auth.db, async (tx) => {
    if (input.tableId) {
      const table = (await tx.query("select id from dining_tables where id = $1 and outlet_id = $2 and is_active", [input.tableId, input.outletId])).rows[0];
      if (!table) throw badRequest("Table not found at this outlet");
      const running = (await tx.query("select id from orders where table_id = $1 and status in ('open', 'billed')", [input.tableId])).rows[0];
      if (running) throw conflict("This table already has a running order");
    }
    const { value, day } = await nextCounter(tx, input.outletId, "order");
    const created = (await tx.query(
      `insert into orders (tenant_id, outlet_id, order_no, business_day, type, source, table_id, guests, customer_name,
                           customer_phone, notes, waiter_id, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12) returning *`,
      [auth.tenantId, input.outletId, value, day, input.type, sourceFor(auth), input.tableId ?? null, input.guests ?? null,
        input.customerName ?? null, input.customerPhone ?? null, input.notes ?? null, auth.id],
    )).rows[0];
    if (input.items.length) {
      const lines = await priceLines(tx, input.outletId, input.items, input.type);
      await insertLines(tx, auth.tenantId!, created.id, lines, { status: "new", addedBy: auth.id, source: sourceFor(auth) });
      await sendToKitchen(tx, created, auth.id);
    }
    await recalcOrder(tx, created.id);
    await audit(tx, req, { action: "order.create", entity: "order", entityId: created.id, outletId: input.outletId });
    return getOrderDetail(tx, created.id);
  });
  publish({ kind: "order", outletId: order.outlet_id, orderId: order.id, tableId: order.table_id ?? undefined });
  res.status(201).json({ order });
});

/** Adds items and sends them straight to the kitchen. */
ordersRouter.post("/:id/items", requirePermission("orders.take"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { items } = z.object({ items: z.array(lineSchema).min(1).max(100) }).parse(req.body);
  const auth = req.auth!;
  const order = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    if (o.status !== "open") throw conflict("The bill is already printed; reopen it to add items");
    const lines = await priceLines(tx, o.outlet_id, items, o.type);
    await insertLines(tx, auth.tenantId!, id, lines, { status: "new", addedBy: auth.id, source: sourceFor(auth) });
    await sendToKitchen(tx, o, auth.id);
    await recalcOrder(tx, id);
    await audit(tx, req, { action: "order.add_items", entity: "order", entityId: id, outletId: o.outlet_id, meta: { count: items.length } });
    return getOrderDetail(tx, id);
  });
  publish({ kind: "kot", outletId: order.outlet_id, orderId: id, tableId: order.table_id ?? undefined });
  res.json({ order });
});

/**
 * One tap for the whole table: marks dishes served. With a kitchen screen only the ones the kitchen has marked
 * ready; without one, everything that has gone to the kitchen.
 */
ordersRouter.post("/:id/served", requirePermission("orders.take"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const order = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    assertOpen(o);
    const screen = await hasKitchenScreen(tx, o.outlet_id, auth.entitlements?.features);
    await tx.query(
      "update order_items set status = 'served' where order_id = $1 and status = any($2::text[])",
      [id, screen ? ["ready"] : ["new", "preparing", "ready"]],
    );
    return getOrderDetail(tx, id);
  });
  publish({ kind: "item", outletId: order.outlet_id, orderId: id, tableId: order.table_id ?? undefined });
  res.json({ order });
});

/**
 * Voids a line, with a reason. Floor staff (orders.take) can cancel a dish the kitchen hasn't started yet
 * (e.g. a guest's QR mistake); once it is cooking, ready or served it needs a manager (orders.void).
 */
ordersRouter.post("/:id/items/:itemId/void", requirePermission("orders.take"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const itemId = z.string().uuid().parse(req.params.itemId);
  const { reason } = z.object({ reason: z.string().trim().min(2).max(200) }).parse(req.body);
  const auth = req.auth!;
  const order = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    if (o.status !== "open") throw conflict("Reopen the bill before changing items");
    const item = (await tx.query("select * from order_items where id = $1 and order_id = $2", [itemId, id])).rows[0];
    if (!item || item.status === "void") throw notFound("Item not found");
    if (item.status !== "new" && !can(auth, "orders.void")) throw forbidden("A manager must void dishes the kitchen has started");
    await tx.query("update order_items set status = 'void', void_reason = $2, voided_by = $3 where id = $1", [itemId, reason, auth.id]);
    // The kitchen already has it on a KOT: print a void slip so it is not made.
    if (item.kot_id && item.status !== "served") await queueVoids(tx, [itemId], reason, auth.id);
    await recalcOrder(tx, id);
    await audit(tx, req, { action: "order.void_item", entity: "order_item", entityId: itemId, outletId: o.outlet_id,
      meta: { orderId: id, name: item.name, qty: item.qty, reason, status: item.status } });
    return getOrderDetail(tx, id);
  });
  publish({ kind: "item", outletId: order.outlet_id, orderId: id, tableId: order.table_id ?? undefined });
  res.json({ order });
});

ordersRouter.post("/:id/discount", requirePermission("billing.discount"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { pct, reason } = z.object({ pct: z.number().min(0).max(100), reason: z.string().trim().max(200).optional() }).parse(req.body);
  const auth = req.auth!;
  const order = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    if (o.status !== "open" && o.status !== "billed") throw conflict("This order is already closed");
    if (Number(o.paid_total) > 0) throw conflict("Payments have been taken; discounts can no longer change");
    if (await hasPendingOnlinePayment(tx, id)) throw conflict("The guest is paying online right now; try again in a few minutes");
    await tx.query("update orders set discount_pct = $2, discount_reason = $3 where id = $1", [id, pct, reason ?? null]);
    await recalcOrder(tx, id);
    await audit(tx, req, { action: "order.discount", entity: "order", entityId: id, outletId: o.outlet_id, meta: { pct, reason } });
    return getOrderDetail(tx, id);
  });
  publish({ kind: "order", outletId: order.outlet_id, orderId: id, tableId: order.table_id ?? undefined });
  res.json({ order });
});

/**
 * Waiter asks the counter for the table's bill. The counter sees "Bill requested" on the table (the same request a
 * guest makes from the QR page) and prints it.
 */
ordersRouter.post("/:id/request-bill", requirePermission("orders.take"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const order = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    if (o.status !== "open") throw conflict(o.status === "billed" ? "The bill is already printed" : "This order is already closed");
    if (!o.table_id) throw badRequest("Only table orders ask the counter for the bill");
    const live = (await tx.query("select 1 from order_items where order_id = $1 and status <> 'void' limit 1", [id])).rows[0];
    if (!live) throw conflict("Nothing to bill yet");
    const open = (await tx.query("select id from service_requests where table_id = $1 and type = 'bill' and status = 'open'", [o.table_id])).rows[0];
    if (!open) {
      await tx.query("insert into service_requests (tenant_id, outlet_id, table_id, type) values ($1, $2, $3, 'bill')", [o.tenant_id, o.outlet_id, o.table_id]);
    }
    await audit(tx, req, { action: "order.request_bill", entity: "order", entityId: id, outletId: o.outlet_id });
    return getOrderDetail(tx, id);
  });
  publish({ kind: "request", outletId: order.outlet_id, orderId: id, tableId: order.table_id ?? undefined });
  res.json({ order });
});

/** Prints the bill (counter): freezes items and assigns the GST invoice number. */
ordersRouter.post("/:id/bill", requirePermission("billing.collect"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const order = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    const invoiceNo = await billOrder(tx, o);
    if (o.table_id) {
      await tx.query("update service_requests set status = 'done', resolved_by = $2, resolved_at = now() where table_id = $1 and type = 'bill' and status = 'open'", [o.table_id, auth.id]);
    }
    await audit(tx, req, { action: "order.bill", entity: "order", entityId: id, outletId: o.outlet_id, meta: { invoiceNo } });
    const detail = await getOrderDetail(tx, id);
    // A bill printed again after a reopen is a duplicate.
    await queueBill(tx, detail, auth.id, { duplicate: !!o.invoice_no });
    return detail;
  });
  publish({ kind: "order", outletId: order.outlet_id, orderId: id, tableId: order.table_id ?? undefined });
  res.json({ order });
});

/** Reopens a printed bill to add or change items (manager). Keeps the invoice number. */
ordersRouter.post("/:id/reopen", requirePermission("orders.void"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const order = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    if (o.status !== "billed") throw conflict("Only a printed, unpaid bill can be reopened");
    if (Number(o.paid_total) > 0) throw conflict("Payments have been taken on this bill");
    if (await hasPendingOnlinePayment(tx, id)) throw conflict("The guest is paying online right now; try again in a few minutes");
    await tx.query("update orders set status = 'open' where id = $1", [id]);
    await audit(tx, req, { action: "order.reopen", entity: "order", entityId: id, outletId: o.outlet_id });
    return getOrderDetail(tx, id);
  });
  publish({ kind: "order", outletId: order.outlet_id, orderId: id, tableId: order.table_id ?? undefined });
  res.json({ order });
});

const paymentSchema = z.object({
  method: z.enum(["cash", "upi", "card"]),
  amount: z.number().positive().max(10_000_000),
  tip: z.number().min(0).max(100_000).default(0),
  reference: z.string().trim().max(80).optional(),
});

/** Records a payment at the counter. Split bills = several payments. The order closes once fully paid. */
ordersRouter.post("/:id/payments", requirePermission("billing.collect"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = paymentSchema.parse(req.body);
  const auth = req.auth!;
  const result = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    if (o.status !== "billed") throw conflict("Print the bill before taking payment");
    const due = round2(Number(o.total) - Number(o.paid_total));
    // Cash can be over-tendered (change is returned); other methods must not exceed what is due.
    const applied = Math.min(input.amount, due);
    if (input.method !== "cash" && input.amount > due + 0.001) throw badRequest(`Only ${due} is due`);
    if (applied <= 0) throw conflict("This bill is already paid");
    await tx.query(
      `insert into payments (tenant_id, outlet_id, order_id, method, amount, tip, reference, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [auth.tenantId, o.outlet_id, id, input.method, applied, input.tip, input.reference ?? null, auth.id],
    );
    const paid = round2(Number(o.paid_total) + applied);
    const closed = paid >= Number(o.total) - 0.001;
    await tx.query(
      `update orders set paid_total = $2, tip_total = tip_total + $3,
              status = case when $4 then 'paid' else status end, closed_at = case when $4 then now() else closed_at end
        where id = $1`,
      [id, paid, input.tip, closed],
    );
    if (closed) {
      await tx.query("update order_items set status = 'served' where order_id = $1 and status in ('new', 'preparing', 'ready')", [id]);
      if (o.table_id) {
        await tx.query("update service_requests set status = 'done', resolved_by = $2, resolved_at = now() where table_id = $1 and status = 'open'", [o.table_id, auth.id]);
      }
    }
    await audit(tx, req, { action: "order.payment", entity: "order", entityId: id, outletId: o.outlet_id,
      meta: { method: input.method, amount: applied, tip: input.tip, closed } });
    return { order: await getOrderDetail(tx, id), change: round2(input.amount - applied) };
  });
  publish({ kind: "order", outletId: result.order.outlet_id, orderId: id, tableId: result.order.table_id ?? undefined });
  res.json(result);
});

ordersRouter.post("/:id/cancel", requirePermission("orders.void"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { reason } = z.object({ reason: z.string().trim().min(2).max(200) }).parse(req.body);
  const auth = req.auth!;
  const order = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    assertOpen(o);
    if (Number(o.paid_total) > 0) throw conflict("Refund the payments before cancelling");
    const inKitchen = (await tx.query<{ id: string }>(
      "select id from order_items where order_id = $1 and kot_id is not null and status in ('new', 'preparing', 'ready')", [id],
    )).rows.map((r) => r.id);
    await tx.query("update order_items set status = 'void', void_reason = $2, voided_by = $3 where order_id = $1 and status <> 'void'", [id, reason, auth.id]);
    await tx.query("update orders set status = 'cancelled', closed_at = now(), notes = coalesce(notes || ' | ', '') || 'Cancelled: ' || $2 where id = $1", [id, reason]);
    await queueVoids(tx, inKitchen, reason, auth.id);
    if (o.table_id) {
      await tx.query("update service_requests set status = 'done', resolved_by = $2, resolved_at = now() where table_id = $1 and status = 'open'", [o.table_id, auth.id]);
    }
    await audit(tx, req, { action: "order.cancel", entity: "order", entityId: id, outletId: o.outlet_id, meta: { reason } });
    return getOrderDetail(tx, id);
  });
  publish({ kind: "order", outletId: order.outlet_id, orderId: id, tableId: order.table_id ?? undefined });
  res.json({ order });
});

ordersRouter.post("/:id/move", requirePermission("orders.take"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { tableId } = z.object({ tableId: z.string().uuid() }).parse(req.body);
  const auth = req.auth!;
  const { order, from } = await withContext(auth.db, async (tx) => {
    const o = await lockOrder(tx, auth, id);
    assertOpen(o);
    if (o.type !== "dine_in") throw badRequest("Only dine-in orders sit at a table");
    const table = (await tx.query("select id from dining_tables where id = $1 and outlet_id = $2 and is_active", [tableId, o.outlet_id])).rows[0];
    if (!table) throw badRequest("Table not found at this outlet");
    const busy = (await tx.query("select id from orders where table_id = $1 and status in ('open', 'billed')", [tableId])).rows[0];
    if (busy) throw conflict("That table is occupied");
    await tx.query("update orders set table_id = $2 where id = $1", [id, tableId]);
    await audit(tx, req, { action: "order.move", entity: "order", entityId: id, outletId: o.outlet_id, meta: { from: o.table_id, to: tableId } });
    return { order: await getOrderDetail(tx, id), from: o.table_id as string };
  });
  publish({ kind: "table", outletId: order.outlet_id, orderId: id, tableId: from });
  publish({ kind: "table", outletId: order.outlet_id, orderId: id, tableId });
  res.json({ order });
});

ordersRouter.post("/requests/:id/resolve", requirePermission("orders.take"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const row = await withContext(auth.db, async (tx) => {
    const r = (await tx.query(
      `update service_requests set status = 'done', resolved_by = $2, resolved_at = now()
        where id = $1 and status = 'open' and outlet_id = any($3::uuid[]) returning *`,
      [id, auth.id, auth.outletIds],
    )).rows[0];
    return r;
  });
  if (!row) throw notFound("Request not found");
  publish({ kind: "request", outletId: row.outlet_id, tableId: row.table_id });
  res.json({ ok: true });
});
