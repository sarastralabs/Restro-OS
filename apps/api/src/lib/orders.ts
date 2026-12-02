// Order engine shared by POS, waiter and guest QR flows: pricing, GST, KOTs, numbering.
import type { OrderLineInput } from "@ros/shared";
import type { Tx } from "../db.ts";
import { ensureOpenDay } from "./dayclose.ts";
import { badRequest, conflict, notFound } from "./http.ts";

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Next running number for the outlet's open business day — order #, KOT #, invoice #. */
export async function nextCounter(tx: Tx, outletId: string, kind: "order" | "kot" | "invoice") {
  const open = await ensureOpenDay(tx, outletId);
  const { rows } = await tx.query<{ value: number; day: string }>(
    `insert into outlet_counters (tenant_id, outlet_id, day, kind, value)
     select o.tenant_id, o.id, $3::date, $2, 1 from outlets o where o.id = $1
     on conflict (outlet_id, day, kind) do update set value = outlet_counters.value + 1
     returning value, day::text`,
    [outletId, kind, open.day],
  );
  if (!rows[0]) throw notFound("Outlet not found");
  return rows[0];
}

interface PricedLine {
  itemId: string;
  variantId: string | null;
  name: string;
  variantName: string | null;
  addons: { id: string; name: string; price: number }[];
  qty: number;
  unitPrice: number;
  taxRate: number;
  station: string;
  foodType: string;
  notes: string | null;
}

/** Looks up current menu prices server-side; clients never send prices. */
export async function priceLines(tx: Tx, outletId: string, lines: OrderLineInput[]): Promise<PricedLine[]> {
  if (!lines.length) throw badRequest("Add at least one item");
  const itemIds = [...new Set(lines.map((l) => l.itemId))];
  const items = (await tx.query(
    `select mi.id, mi.name, mi.price, mi.tax_rate, mi.station, mi.food_type, mi.is_active,
            c.is_active as category_active,
            coalesce(oi.is_available, true) as is_available, oi.price_override
       from menu_items mi
       join menu_categories c on c.id = mi.category_id
       left join outlet_items oi on oi.item_id = mi.id and oi.outlet_id = $2
      where mi.id = any($1::uuid[])`,
    [itemIds, outletId],
  )).rows;
  const variants = (await tx.query("select id, item_id, name, price from menu_item_variants where item_id = any($1::uuid[])", [itemIds])).rows;
  const addons = (await tx.query("select id, item_id, name, price from menu_item_addons where item_id = any($1::uuid[])", [itemIds])).rows;

  return lines.map((line) => {
    const item = items.find((i) => i.id === line.itemId);
    if (!item || !item.is_active || !item.category_active) throw badRequest("An item in this order is no longer on the menu");
    if (!item.is_available) throw conflict(`${item.name} is out of stock`);
    const itemVariants = variants.filter((v) => v.item_id === item.id);
    let unitPrice = Number(item.price_override ?? item.price);
    let variantName: string | null = null;
    if (itemVariants.length) {
      const v = itemVariants.find((x) => x.id === line.variantId);
      if (!v) throw badRequest(`Choose a size for ${item.name}`);
      unitPrice = Number(v.price);
      variantName = v.name;
    } else if (line.variantId) {
      throw badRequest(`${item.name} has no sizes`);
    }
    const chosen = [...new Set(line.addonIds ?? [])].map((id) => {
      const a = addons.find((x) => x.id === id && x.item_id === item.id);
      if (!a) throw badRequest(`Invalid add-on for ${item.name}`);
      return { id: a.id, name: a.name, price: Number(a.price) };
    });
    return {
      itemId: item.id,
      variantId: line.variantId ?? null,
      name: item.name,
      variantName,
      addons: chosen,
      qty: line.qty,
      unitPrice,
      taxRate: Number(item.tax_rate),
      station: item.station,
      foodType: item.food_type,
      notes: line.notes?.trim() || null,
    };
  });
}

export async function insertLines(
  tx: Tx, tenantId: string, orderId: string, lines: PricedLine[],
  opts: { status: "pending" | "new"; addedBy: string | null; source: "pos" | "waiter" | "qr" },
) {
  for (const l of lines) {
    await tx.query(
      `insert into order_items (tenant_id, order_id, item_id, variant_id, name, variant_name, addons, qty, unit_price,
                                tax_rate, station, food_type, notes, status, added_by, source)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [tenantId, orderId, l.itemId, l.variantId, l.name, l.variantName, JSON.stringify(l.addons), l.qty, l.unitPrice,
        l.taxRate, l.station, l.foodType, l.notes, opts.status, opts.addedBy, opts.source],
    );
  }
}

/** Puts every unsent line (status new, no KOT yet) on one KOT per kitchen station. */
export async function sendToKitchen(tx: Tx, order: { id: string; tenant_id: string; outlet_id: string }, userId: string | null) {
  const { rows } = await tx.query<{ station: string }>(
    "select distinct station from order_items where order_id = $1 and status = 'new' and kot_id is null order by station",
    [order.id],
  );
  const kots = [];
  for (const { station } of rows) {
    const { value } = await nextCounter(tx, order.outlet_id, "kot");
    const kot = (await tx.query(
      `insert into kots (tenant_id, outlet_id, order_id, kot_no, station, created_by) values ($1,$2,$3,$4,$5,$6) returning *`,
      [order.tenant_id, order.outlet_id, order.id, value, station, userId],
    )).rows[0];
    await tx.query("update order_items set kot_id = $1 where order_id = $2 and station = $3 and status = 'new' and kot_id is null",
      [kot.id, order.id, station]);
    kots.push(kot);
  }
  return kots;
}

/** Recomputes totals. Prices exclude GST; discount applies before tax; total rounds to the rupee. */
export async function recalcOrder(tx: Tx, orderId: string) {
  const order = (await tx.query(
    `select o.id, o.discount_pct, o.type, ot.service_charge_pct from orders o join outlets ot on ot.id = o.outlet_id where o.id = $1`,
    [orderId],
  )).rows[0];
  if (!order) throw notFound("Order not found");
  const lines = (await tx.query(
    "select qty, unit_price, tax_rate, addons from order_items where order_id = $1 and status not in ('void', 'pending')",
    [orderId],
  )).rows;
  const pct = Number(order.discount_pct) / 100;
  let subtotal = 0;
  let tax = 0;
  for (const l of lines) {
    const addonTotal = (l.addons as { price: number }[]).reduce((s, a) => s + Number(a.price), 0);
    const gross = l.qty * (Number(l.unit_price) + addonTotal);
    subtotal += gross;
    tax += round2(gross * (1 - pct) * Number(l.tax_rate) / 100);
  }
  subtotal = round2(subtotal);
  const discount = round2(subtotal * pct);
  const serviceCharge = order.type === "dine_in" ? round2((subtotal - discount) * Number(order.service_charge_pct) / 100) : 0;
  const raw = round2(subtotal - discount + serviceCharge + tax);
  const total = Math.round(raw);
  await tx.query(
    `update orders set subtotal = $2, discount = $3, service_charge = $4, tax_total = $5, round_off = $6, total = $7 where id = $1`,
    [orderId, subtotal, discount, serviceCharge, round2(tax), round2(total - raw), total],
  );
}

/** Freezes an open order for payment and assigns its GST invoice number. Caller holds the row lock. */
export async function billOrder(tx: Tx, o: { id: string; outlet_id: string; status: string; invoice_no: string | null }) {
  if (o.status !== "open") throw conflict("This order is not open");
  const pending = (await tx.query("select count(*)::int as n from order_items where order_id = $1 and status = 'pending'", [o.id])).rows[0].n;
  if (pending) throw conflict("Approve or reject the guest's pending items first");
  const live = (await tx.query("select count(*)::int as n from order_items where order_id = $1 and status <> 'void'", [o.id])).rows[0].n;
  if (!live) throw conflict("There is nothing to bill");
  await recalcOrder(tx, o.id);
  let invoiceNo = o.invoice_no;
  if (!invoiceNo) {
    const { value, day } = await nextCounter(tx, o.outlet_id, "invoice");
    const outlet = (await tx.query("select code from outlets where id = $1", [o.outlet_id])).rows[0];
    invoiceNo = `${outlet.code}/${day.replaceAll("-", "").slice(2)}/${String(value).padStart(4, "0")}`;
  }
  await tx.query("update orders set status = 'billed', billed_at = now(), invoice_no = $2 where id = $1", [o.id, invoiceNo]);
  return invoiceNo;
}

/** True while a guest has an online payment in progress (created in the last 15 minutes). */
export async function hasPendingOnlinePayment(tx: Tx, orderId: string) {
  const r = await tx.query(
    "select 1 from payments where order_id = $1 and status = 'pending' and created_at > now() - interval '15 minutes' limit 1",
    [orderId],
  );
  return !!r.rows[0];
}

export async function getOrderDetail(tx: Tx, orderId: string) {
  const order = (await tx.query(
    `select o.*, t.name as table_name, w.name as waiter_name, ot.name as outlet_name, ot.code as outlet_code,
            ot.gstin as outlet_gstin, ot.address as outlet_address, tn.name as tenant_name
       from orders o
       join outlets ot on ot.id = o.outlet_id
       join tenants tn on tn.id = o.tenant_id
       left join dining_tables t on t.id = o.table_id
       left join users w on w.id = o.waiter_id
      where o.id = $1`,
    [orderId],
  )).rows[0];
  if (!order) return null;
  const items = (await tx.query(
    `select oi.*, k.kot_no from order_items oi left join kots k on k.id = oi.kot_id where oi.order_id = $1 order by oi.created_at, oi.name`,
    [orderId],
  )).rows;
  const payments = (await tx.query("select * from payments where order_id = $1 order by created_at", [orderId])).rows;
  return { ...order, items, payments };
}
