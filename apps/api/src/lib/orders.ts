// Order engine shared by POS, waiter and guest QR flows: pricing, GST, KOTs, numbering.
import { priceForChannel, type OrderLineInput, type OrderType } from "@ros/shared";
import type { Tx } from "../db.ts";
import { ensureOpenDay } from "./dayclose.ts";
import { badRequest, conflict, notFound } from "./http.ts";
import { queueKot } from "./printing.ts";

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
  upsellOf: string | null;
  combo: ComboPart[];
}

/** One dish inside a combo line, as ordered. */
export interface ComboPart { group: string; item_id: string; name: string; extra: number; food_type: string }

const FOOD_RANK: Record<string, number> = { veg: 0, egg: 1, non_veg: 2 };

/** "1", "2", "1–2" or "up to 2" for a choice group. */
const chooseLabel = (min: number, max: number) => (min === max ? `${min}` : min === 0 ? `up to ${max}` : `${min}–${max}`);

/** Looks up current menu prices server-side; clients never send prices. */
/**
 * Prices lines on the server for an order type (channel). A category outside its serving hours at this outlet
 * can't be ordered. Price: the channel's own price if set (takeaway/delivery), else the outlet's override, else
 * the dish's normal price; for a size, the size's channel price, else the size's price.
 */
export async function priceLines(tx: Tx, outletId: string, lines: OrderLineInput[], channel: OrderType): Promise<PricedLine[]> {
  if (!lines.length) throw badRequest("Add at least one item");
  const itemIds = [...new Set(lines.map((l) => l.itemId))];
  const items = (await tx.query(
    `select mi.id, mi.name, mi.price, mi.channel_prices, mi.tax_rate, mi.station, mi.food_type, mi.is_active, mi.is_combo,
            c.is_active as category_active, c.name as category_name,
            to_char(c.available_from, 'HH24:MI') as available_from, to_char(c.available_to, 'HH24:MI') as available_to,
            menu_category_open(c.available_from, c.available_to, c.available_days, o.timezone) as open_now,
            coalesce(oi.is_available, true) as is_available, oi.price_override
       from menu_items mi
       join menu_categories c on c.id = mi.category_id
       join outlets o on o.id = $2
       left join outlet_items oi on oi.item_id = mi.id and oi.outlet_id = $2
      where mi.id = any($1::uuid[])`,
    [itemIds, outletId],
  )).rows;
  const variants = (await tx.query("select id, item_id, name, price, channel_prices from menu_item_variants where item_id = any($1::uuid[])", [itemIds])).rows;
  const addons = (await tx.query("select id, item_id, name, price from menu_item_addons where item_id = any($1::uuid[])", [itemIds])).rows;
  // Combos: their choice groups and the dishes in them (with stock at this outlet).
  const comboIds = items.filter((i) => i.is_combo).map((i) => i.id);
  const groups = comboIds.length
    ? (await tx.query("select id, combo_id, name, min_choose, max_choose from menu_combo_groups where combo_id = any($1::uuid[]) order by sort_order", [comboIds])).rows
    : [];
  const options = groups.length
    ? (await tx.query(
      `select co.group_id, co.item_id, co.extra_price, mi.name, mi.food_type, mi.is_active, coalesce(oi.is_available, true) as is_available
         from menu_combo_options co join menu_items mi on mi.id = co.item_id
         left join outlet_items oi on oi.item_id = mi.id and oi.outlet_id = $2
        where co.group_id = any($1::uuid[]) order by co.sort_order`,
      [groups.map((g) => g.id), outletId],
    )).rows
    : [];

  return lines.map((line) => {
    const item = items.find((i) => i.id === line.itemId);
    if (!item || !item.is_active || !item.category_active) throw badRequest("An item in this order is no longer on the menu");
    if (!item.open_now) {
      const hours = item.available_from ? ` (served ${item.available_from}–${item.available_to})` : "";
      throw conflict(`${item.name} is not being served right now${hours}`);
    }
    if (!item.is_available) throw conflict(`${item.name} is out of stock`);
    const itemVariants = variants.filter((v) => v.item_id === item.id);
    let unitPrice = priceForChannel(item.price_override ?? item.price, item.channel_prices, channel);
    let variantName: string | null = null;
    if (itemVariants.length) {
      const v = itemVariants.find((x) => x.id === line.variantId);
      if (!v) throw badRequest(`Choose a size for ${item.name}`);
      unitPrice = priceForChannel(v.price, v.channel_prices, channel);
      variantName = v.name;
    } else if (line.variantId) {
      throw badRequest(`${item.name} has no sizes`);
    }
    const chosen = [...new Set(line.addonIds ?? [])].map((id) => {
      const a = addons.find((x) => x.id === id && x.item_id === item.id);
      if (!a) throw badRequest(`Invalid add-on for ${item.name}`);
      return { id: a.id, name: a.name, price: Number(a.price) };
    });
    const combo: ComboPart[] = [];
    if (item.is_combo) {
      const myGroups = groups.filter((g) => g.combo_id === item.id);
      if ((line.combo ?? []).some((c) => !myGroups.some((g) => g.id === c.groupId))) throw badRequest(`Invalid choice for ${item.name}`);
      const picks = new Map((line.combo ?? []).map((c) => [c.groupId, [...new Set(c.itemIds)]]));
      for (const g of myGroups) {
        const opts = options.filter((o) => o.group_id === g.id);
        // A group with a single option is a fixed part of the combo: filled in when the app leaves it out.
        const ids = picks.get(g.id) ?? (opts.length === 1 && g.min_choose >= 1 ? [opts[0].item_id] : []);
        if (ids.length < g.min_choose || ids.length > g.max_choose) {
          throw badRequest(`${item.name}: choose ${chooseLabel(g.min_choose, g.max_choose)} in “${g.name}”`);
        }
        for (const id of ids) {
          const o = opts.find((x) => x.item_id === id);
          if (!o) throw badRequest(`${item.name}: invalid choice in “${g.name}”`);
          if (!o.is_active || !o.is_available) throw conflict(`${o.name} (in ${item.name}) is out of stock`);
          combo.push({ group: g.name, item_id: o.item_id, name: o.name, extra: Number(o.extra_price), food_type: o.food_type });
        }
      }
      unitPrice += combo.reduce((s, p) => s + p.extra, 0);
    } else if (line.combo?.length) {
      throw badRequest(`${item.name} is not a combo`);
    }
    // A combo is as non-veg as the most non-veg dish picked in it.
    const foodType = combo.reduce((t, p) => ((FOOD_RANK[p.food_type] ?? 0) > (FOOD_RANK[t] ?? 0) ? p.food_type : t), combo.length ? "veg" : item.food_type);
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
      foodType,
      notes: line.notes?.trim() || null,
      // Only counts as an upsell if the suggesting dish is a different dish.
      upsellOf: line.upsellOf && line.upsellOf !== item.id ? line.upsellOf : null,
      combo,
    };
  });
}

export async function insertLines(
  tx: Tx, tenantId: string, orderId: string, lines: PricedLine[],
  opts: { status: "new"; addedBy: string | null; source: "pos" | "waiter" | "qr" },
) {
  for (const l of lines) {
    await tx.query(
      `insert into order_items (tenant_id, order_id, item_id, variant_id, name, variant_name, addons, qty, unit_price,
                                tax_rate, station, food_type, notes, status, added_by, source, upsell_of, combo)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [tenantId, orderId, l.itemId, l.variantId, l.name, l.variantName, JSON.stringify(l.addons), l.qty, l.unitPrice,
        l.taxRate, l.station, l.foodType, l.notes, opts.status, opts.addedBy, opts.source, l.upsellOf, JSON.stringify(l.combo)],
    );
  }
}

/** Puts every unsent line (status new, no KOT yet) on one KOT per kitchen station, and prints each on its station's printers. */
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
    await queueKot(tx, kot.id, userId);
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
            ot.gstin as outlet_gstin, ot.address as outlet_address, tn.name as tenant_name,
            exists (select 1 from service_requests r where r.table_id = o.table_id and r.type = 'bill' and r.status = 'open') as bill_requested,
            (ot.kitchen_screen and coalesce((select (e.features->>'kitchen_display')::boolean from tenant_entitlements(o.tenant_id) e), false)) as kitchen_screen,
            (ot.feedback_enabled and coalesce((select (e.features->>'feedback')::boolean from tenant_entitlements(o.tenant_id) e), false)) as feedback_on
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
