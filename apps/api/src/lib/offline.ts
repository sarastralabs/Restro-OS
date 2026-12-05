           // Offline mode: what a counter computer keeps to work without the internet, and how its orders come back.
//
// - The snapshot: the outlet, its menu (this outlet's prices and stock, serving hours), tables, the computer's own
//   printers, the open business day, and the computer's offline series (D1, D2, ...).
// - An uploaded order keeps what the guest saw: its printed bill's totals, invoice number (the computer's own series,
//   e.g. BLR-IND/261205/D1-0007) and payments. Anything worth a look is noted on the order (offline_issues):
//   prices that differ from the menu now, totals that don't add up, a table that had another order, a closed day.
// - The same order uploaded twice is recognised (computer + offline reference) and not created again.
import { computeTotals, type OrderType } from "@ros/shared";
import type { Tx } from "../db.ts";
import { audit } from "./audit.ts";
import { loadMenu } from "../routes/menu.ts";

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** The computer's offline series at its outlet, given on first use (1, 2, 3 ...). */
export async function offlineSeries(tx: Tx, deviceId: string, outletId: string) {
  const cur = (await tx.query<{ offline_series: number | null }>("select offline_series from desktop_devices where id = $1 for update", [deviceId])).rows[0];
  if (cur?.offline_series) return cur.offline_series;
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`series:${outletId}`]);
  const next = (await tx.query<{ n: number }>("select coalesce(max(offline_series), 0) + 1 as n from desktop_devices where outlet_id = $1", [outletId])).rows[0].n;
  await tx.query("update desktop_devices set offline_series = $2 where id = $1", [deviceId, next]);
  return next;
}

export async function snapshot(tx: Tx, device: { deviceId: string; outletId: string; tenantId: string }) {
  const outlet = (await tx.query(
    `select o.id, o.name, o.code, o.gstin, o.address, o.timezone, o.service_charge_pct, tn.name as restaurant, tn.slug,
            (now() at time zone o.timezone)::date::text as today
       from outlets o join tenants tn on tn.id = o.tenant_id where o.id = $1`,
    [device.outletId],
  )).rows[0];
  const series = await offlineSeries(tx, device.deviceId, device.outletId);
  const openDay = (await tx.query<{ day: string }>("select day::text as day from business_days where outlet_id = $1 and status = 'open'", [device.outletId])).rows[0]?.day ?? null;
  const menu = await loadMenu(tx, device.outletId, { activeOnly: true });
  const tables = (await tx.query("select id, name, area, seats from dining_tables where outlet_id = $1 and is_active order by area, name", [device.outletId])).rows;
  // The computer's highest numbers so far: a reinstalled or reset computer carries on after them, never reusing one.
  const used = (await tx.query<{ orders: number | null; kots: number | null }>(
    `select (select max(substring(offline_ref from '-([0-9]+)$')::int) from orders where offline_device_id = $1) as orders,
            (select max(substring(k.offline_ref from '-K([0-9]+)$')::int) from kots k join orders o on o.id = k.order_id where o.offline_device_id = $1) as kots`,
    [device.deviceId],
  )).rows[0];
  const invoiceRows = (await tx.query<{ day: string; n: number }>(
    `select business_day::text as day, max(substring(invoice_no from '/D' || $2::text || '-([0-9]+)$')::int) as n
       from orders where outlet_id = $1 and invoice_no like '%/D' || $2::text || '-%' and business_day > current_date - 40 group by 1`,
    [device.outletId, series],
  )).rows;
  const printers = (await tx.query(
    `select id, name, connection, host, port, system_name as "systemName", paper_width as "paperWidth", stations, prints_bills as "printsBills", copies
       from printers where outlet_id = $1 and is_active and (device_id = $2 or (device_id is null and connection = 'network')) order by created_at`,
    [device.outletId, device.deviceId],
  )).rows;
  return {
    fetchedAt: new Date().toISOString(),
    series,
    restaurant: { name: outlet.restaurant, slug: outlet.slug },
    outlet: { id: outlet.id, name: outlet.name, code: outlet.code, gstin: outlet.gstin, address: outlet.address, timezone: outlet.timezone, serviceChargePct: Number(outlet.service_charge_pct) },
    // Offline orders count on the business day that is open now, or the outlet's date when none is.
    businessDay: openDay ?? outlet.today,
    used: { orders: used.orders ?? 0, kots: used.kots ?? 0, invoices: Object.fromEntries(invoiceRows.map((r) => [r.day, r.n])) },
    menu,
    tables,
    printers,
  };
}

export interface OfflineLine {
  itemId: string | null; variantId?: string | null; name: string; variantName?: string | null;
  addons: { id: string; name: string; price: number }[]; qty: number; unitPrice: number; taxRate: number; station: string;
  foodType?: string | null; notes?: string | null; kotRef?: string | null; voided?: boolean; voidReason?: string | null;
}
export interface OfflineOrder {
  clientId: string; ref: string; type: OrderType; tableId?: string | null; guests?: number | null; customerName?: string | null;
  createdAt: string; businessDay: string; discountPct: number;
  items: OfflineLine[]; kots: { ref: string; station: string; createdAt: string }[];
  totals: { subtotal: number; discount: number; serviceCharge: number; tax: number; roundOff: number; total: number };
  status: "open" | "billed" | "paid" | "cancelled";
  invoiceNo?: string | null; billedAt?: string | null; closedAt?: string | null; cancelReason?: string | null;
  payments: { method: "cash" | "card" | "upi"; amount: number; tip: number; createdAt: string; reference?: string | null }[];
}

export type SyncResult =
  | { clientId: string; status: "created"; orderId: string; orderNo: number; issues: string[] }
  | { clientId: string; status: "duplicate"; orderId: string };

/** Next number in a counter (order, kot) for a given business day, without opening a day. */
async function counter(tx: Tx, outletId: string, day: string, kind: "order" | "kot") {
  return (await tx.query<{ value: number }>(
    `insert into outlet_counters (tenant_id, outlet_id, day, kind, value)
     select o.tenant_id, o.id, $3::date, $2, 1 from outlets o where o.id = $1
     on conflict (outlet_id, day, kind) do update set value = outlet_counters.value + 1 returning value`,
    [outletId, kind, day],
  )).rows[0].value;
}

export async function syncOrder(tx: Tx, req: import("express").Request, device: { deviceId: string; outletId: string; tenantId: string }, o: OfflineOrder, serviceChargePct: number): Promise<SyncResult> {
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`offline:${device.deviceId}:${o.ref}`]);
  // Sent before (e.g. the answer got lost): recognised by the order's own id, not created twice.
  const dup = (await tx.query<{ id: string }>("select id from orders where offline_client_id = $1", [o.clientId])).rows[0];
  if (dup) return { clientId: o.clientId, status: "duplicate", orderId: dup.id };
  // The same printed number on a different order: refuse, so it stays on the computer with the reason, never lost.
  const clash = (await tx.query("select 1 from orders where offline_device_id = $1 and offline_ref = $2", [device.deviceId, o.ref])).rows[0];
  if (clash) throw new Error(`Offline number ${o.ref} was already used for another order from this computer`);
  const issues: string[] = [];

  // The business day: the one the computer used if the server knows it; otherwise the day open now.
  let day = o.businessDay;
  const known = (await tx.query<{ status: string }>("select status from business_days where outlet_id = $1 and day = $2::date", [device.outletId, day])).rows[0];
  if (!known) {
    const open = (await tx.query<{ day: string }>("select day::text as day from business_days where outlet_id = $1 and status = 'open'", [device.outletId])).rows[0];
    if (open) {
      if (open.day !== day) issues.push(`Counted on the open business day ${open.day} (taken offline on ${day})`);
      day = open.day;
    } else {
      await tx.query("insert into business_days (tenant_id, outlet_id, day) values ($1, $2, $3::date) on conflict do nothing", [device.tenantId, device.outletId, day]);
    }
  } else if (known.status === "closed") {
    issues.push(`Business day ${day} was already closed when this offline order arrived`);
  }

  // A table that got another order meanwhile (from the waiter app or another computer). A table runs one order at a
  // time, so a running offline order is then saved without the table, named after it, for the counter to sort out.
  if (o.tableId) {
    const t = (await tx.query<{ name: string }>("select name from dining_tables where id = $1 and outlet_id = $2", [o.tableId, device.outletId])).rows[0];
    if (!t) { issues.push("The table no longer exists; saved without a table"); o.tableId = null; }
    else if (o.status === "open" || o.status === "billed") {
      const busy = (await tx.query("select order_no from orders where table_id = $1 and status in ('open', 'billed') limit 1", [o.tableId])).rows[0];
      if (busy) {
        issues.push(`Table ${t.name} also had order #${busy.order_no} running, so this offline order was saved without the table: move it or settle it at the counter`);
        o.customerName = o.customerName || `Table ${t.name} (offline)`;
        o.tableId = null;
      }
    }
  }

  // Totals: the printed bill is what the guest paid; check it adds up, and note prices that differ from the menu now.
  const live = o.items.filter((i) => !i.voided);
  const check = computeTotals(live.map((l) => ({ qty: l.qty, unitPrice: l.unitPrice, taxRate: l.taxRate, addons: l.addons })), o.discountPct, o.type, serviceChargePct);
  if (Math.abs(check.total - o.totals.total) > 0.5) issues.push(`Bill total ₹${o.totals.total} differs from its lines (₹${check.total})`);
  const ids = [...new Set(live.map((l) => l.itemId).filter(Boolean))] as string[];
  if (ids.length) {
    const menu = new Map((await tx.query<{ id: string; name: string; price: string; channel_prices: any; price_override: string | null }>(
      `select mi.id, mi.name, mi.price, mi.channel_prices, oi.price_override from menu_items mi
         left join outlet_items oi on oi.item_id = mi.id and oi.outlet_id = $2 where mi.id = any($1::uuid[])`,
      [ids, device.outletId],
    )).rows.map((r) => [r.id, r]));
    for (const l of live) {
      if (!l.itemId) continue;
      const m = menu.get(l.itemId);
      if (!m) { issues.push(`${l.name} is no longer on the menu`); continue; }
      if (l.variantId) continue; // sizes: price checked by the total above
      const special = o.type === "dine_in" ? undefined : m.channel_prices?.[o.type];
      const now = Number(special ?? m.price_override ?? m.price);
      if (Math.abs(now - l.unitPrice) > 0.009) issues.push(`${l.name} was ₹${l.unitPrice} offline; the menu says ₹${now} now`);
    }
  }

  const orderNo = await counter(tx, device.outletId, day, "order");
  const paid = round2(o.payments.reduce((s, p) => s + p.amount, 0));
  const tips = round2(o.payments.reduce((s, p) => s + (p.tip ?? 0), 0));
  const row = (await tx.query<{ id: string }>(
    `insert into orders (tenant_id, outlet_id, order_no, business_day, type, source, table_id, status, guests, customer_name, discount_pct,
                         invoice_no, subtotal, discount, service_charge, tax_total, round_off, total, paid_total, tip_total,
                         created_at, billed_at, closed_at, notes, offline_device_id, offline_ref, offline_created_at, offline_issues, offline_client_id)
     values ($1,$2,$3,$4,$5,'pos',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$20,$26,$27) returning id`,
    [device.tenantId, device.outletId, orderNo, day, o.type, o.tableId ?? null, o.status, o.guests ?? null, o.customerName ?? null, o.discountPct,
      o.invoiceNo ?? null, o.totals.subtotal, o.totals.discount, o.totals.serviceCharge, o.totals.tax, o.totals.roundOff, o.totals.total, paid, tips,
      o.createdAt, o.billedAt ?? null, o.closedAt ?? null, o.cancelReason ? `Cancelled offline: ${o.cancelReason}` : null,
      device.deviceId, o.ref, issues.length ? JSON.stringify(issues) : null, o.clientId],
  )).rows[0];

  const kotIds = new Map<string, string>();
  for (const k of o.kots) {
    const kotNo = await counter(tx, device.outletId, day, "kot");
    const kr = (await tx.query<{ id: string }>(
      "insert into kots (tenant_id, outlet_id, order_id, kot_no, station, created_at, offline_ref) values ($1,$2,$3,$4,$5,$6,$7) returning id",
      [device.tenantId, device.outletId, row.id, kotNo, k.station, k.createdAt, k.ref],
    )).rows[0];
    kotIds.set(k.ref, kr.id);
  }
  // Dishes on a finished order were served; on a running one they're with the kitchen (on a KOT) or not yet sent.
  for (const l of o.items) {
    const status = l.voided ? "void" : o.status === "paid" || o.status === "billed" ? "served" : l.kotRef ? "new" : "new";
    await tx.query(
      `insert into order_items (tenant_id, order_id, item_id, variant_id, name, variant_name, addons, qty, unit_price, tax_rate, station, food_type,
                                notes, status, kot_id, source, void_reason, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'pos',$16,$17)`,
      [device.tenantId, row.id, l.itemId, l.variantId ?? null, l.name, l.variantName ?? null, JSON.stringify(l.addons ?? []), l.qty, l.unitPrice, l.taxRate,
        l.station, l.foodType ?? null, l.notes ?? null, status, l.kotRef ? kotIds.get(l.kotRef) ?? null : null, l.voided ? l.voidReason ?? "Voided offline" : null, o.createdAt],
    );
  }
  for (const p of o.payments) {
    await tx.query(
      "insert into payments (tenant_id, outlet_id, order_id, method, amount, tip, reference, status, created_at) values ($1,$2,$3,$4,$5,$6,$7,'captured',$8)",
      [device.tenantId, device.outletId, row.id, p.method, p.amount, p.tip ?? 0, p.reference ?? `offline ${o.ref}`, p.createdAt],
    );
  }
  await audit(tx, req, { action: "offline.order_synced", entity: "order", entityId: row.id, outletId: device.outletId, tenantId: device.tenantId,
    meta: { ref: o.ref, invoiceNo: o.invoiceNo ?? null, total: o.totals.total, status: o.status, issues } });
  return { clientId: o.clientId, status: "created", orderId: row.id, orderNo, issues };
}

/** True when the outlet's counter computers were working recently but none is reachable now (they're offline). */
export async function countersOffline(tx: Tx, outletId: string) {
  const r = (await tx.query<{ recent: boolean; live: boolean }>(
    `select bool_or(agent_seen_at > now() - interval '12 hours') as recent, bool_or(agent_seen_at > now() - interval '90 seconds') as live
       from desktop_devices where outlet_id = $1 and activated_at is not null and revoked_at is null`,
    [outletId],
  )).rows[0];
  return !!r?.recent && !r.live;
}
