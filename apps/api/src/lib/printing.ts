// Thermal printing: which printers a ticket goes to, the ticket layouts (KOT, void slip, bill, test page) and the
// print queue. A job's ESC/POS bytes are built here when it is queued; the desktop app only sends them on.
import type { Tx } from "../db.ts";
import { EscPos, type PaperWidth } from "./escpos.ts";
import { notFound } from "./http.ts";
import { env } from "../env.ts";

export interface Printer {
  id: string;
  tenant_id: string;
  outlet_id: string;
  name: string;
  connection: "network" | "system";
  host: string | null;
  port: number;
  system_name: string | null;
  device_id: string | null;
  paper_width: PaperWidth;
  stations: string[];
  prints_bills: boolean;
  copies: number;
  is_active: boolean;
}

const money = (n: number | string) => Number(n).toFixed(2);

/** Date and time at the outlet, e.g. "04/12/26 7:45 pm". */
const at = (d: Date | string, tz: string) =>
  new Date(d).toLocaleString("en-IN", { timeZone: tz, dateStyle: "short", timeStyle: "short" });

const TYPE_LABEL: Record<string, string> = { dine_in: "Dine-in", takeaway: "Takeaway", delivery: "Delivery" };

interface Line {
  qty: number;
  name: string;
  variant_name: string | null;
  addons: { name: string; price: number | string }[];
  combo: { group: string; name: string }[];
  notes: string | null;
  unit_price?: string;
}

/** Sizes, add-ons, combo picks and notes under a dish, indented. */
function lineDetails(p: EscPos, l: Line, indent = "   ") {
  if (l.variant_name) p.text(`${indent}(${l.variant_name})`);
  for (const a of l.addons ?? []) p.text(`${indent}+ ${a.name}`);
  for (const c of l.combo ?? []) p.text(`${indent}- ${c.group}: ${c.name}`);
  if (l.notes) p.text(`${indent}>> ${l.notes}`, { bold: true });
}

// Layouts -------------------------------------------------------------------------------------

interface KotData {
  kot_no: number; station: string; created_at: Date; order_no: number; type: string; table_name: string | null;
  guests: number | null; customer_name: string | null; order_notes: string | null; by_name: string | null; source: string;
  timezone: string;
}

export function kotTicket(width: PaperWidth, k: KotData, lines: Line[], opts: { reprint?: boolean } = {}) {
  const big = width === 80;
  const p = new EscPos(width);
  p.text(`KOT ${k.kot_no}`, { big: true, bold: true, align: "center" });
  p.text(k.station.toUpperCase(), { bold: true, align: "center" });
  if (opts.reprint) p.text("** REPRINT **", { bold: true, align: "center" });
  p.rule();
  p.pair(k.table_name ? `Table ${k.table_name}` : TYPE_LABEL[k.type] ?? k.type, `#${k.order_no}`, { bold: true, big });
  p.pair(at(k.created_at, k.timezone), k.guests ? `${k.guests} guests` : "");
  p.text(k.source === "qr" ? "QR order" : `By: ${k.by_name ?? "-"}`);
  if (k.customer_name) p.text(`Customer: ${k.customer_name}`);
  p.rule();
  for (const l of lines) {
    p.text(`${l.qty} x ${l.name}`, { bold: true, big });
    lineDetails(p, l);
  }
  p.rule();
  if (k.order_notes) p.text(`Note: ${k.order_notes}`, { bold: true });
  return p.cut().build();
}

export function voidTicket(width: PaperWidth, k: Omit<KotData, "guests" | "customer_name" | "order_notes" | "source">, lines: Line[], reason: string, voidedBy: string | null) {
  const p = new EscPos(width);
  p.text("*** VOID ***", { big: true, bold: true, align: "center" });
  p.text(`${k.station.toUpperCase()} | KOT ${k.kot_no}`, { bold: true, align: "center" });
  p.rule();
  p.pair(k.table_name ? `Table ${k.table_name}` : TYPE_LABEL[k.type] ?? k.type, `#${k.order_no}`, { bold: true });
  p.text(at(new Date(), k.timezone));
  p.rule();
  for (const l of lines) {
    p.text(`CANCEL ${l.qty} x ${l.name}`, { bold: true, big: width === 80 });
    lineDetails(p, l);
  }
  p.rule();
  p.text(`Reason: ${reason}`);
  if (voidedBy) p.text(`By: ${voidedBy}`);
  return p.cut().build();
}

/** The GST bill, laid out like the on-screen bill. */
export function billTicket(width: PaperWidth, o: any, tz: string, opts: { duplicate?: boolean } = {}) {
  const p = new EscPos(width);
  p.text(o.tenant_name, { bold: true, align: "center", big: width === 80 });
  p.text(o.outlet_name, { align: "center" });
  if (o.outlet_address) p.text(o.outlet_address, { align: "center" });
  if (o.outlet_gstin) p.text(`GSTIN ${o.outlet_gstin}`, { align: "center" });
  p.text("TAX INVOICE", { bold: true, align: "center" });
  if (opts.duplicate) p.text("DUPLICATE", { align: "center" });
  p.rule();
  p.pair(`Bill ${o.invoice_no ?? "-"}`, `#${o.order_no}`);
  p.pair(o.table_name ? `Table ${o.table_name}` : TYPE_LABEL[o.type] ?? o.type, at(o.billed_at ?? o.created_at, tz));
  if (o.customer_name) p.text(`Customer: ${o.customer_name}`);
  p.rule();
  const lines = (o.items as any[]).filter((i) => i.status !== "void" && i.status !== "pending");
  for (const i of lines) {
    const addons = (i.addons as { price: number | string }[]).reduce((s, a) => s + Number(a.price), 0);
    p.pair(`${i.qty} ${i.name}`, money(i.qty * (Number(i.unit_price) + addons)));
    lineDetails(p, { ...i, notes: null }, "  ");
  }
  p.rule();
  const tax = Number(o.tax_total);
  p.pair("Subtotal", money(o.subtotal));
  if (Number(o.discount) > 0) p.pair(`Discount (${Number(o.discount_pct)}%)`, `-${money(o.discount)}`);
  if (Number(o.service_charge) > 0) p.pair("Service charge", money(o.service_charge));
  p.pair("CGST", money(tax / 2));
  p.pair("SGST", money(tax / 2));
  if (Number(o.round_off) !== 0) p.pair("Round off", money(o.round_off));
  p.pair("TOTAL", `Rs.${money(o.total)}`, { bold: true, big: width === 80 });
  const payments = (o.payments as any[]).filter((x) => x.status === "captured");
  if (payments.length) {
    p.rule();
    for (const x of payments) p.pair(String(x.method).toUpperCase(), money(x.amount));
    if (Number(o.tip_total) > 0) p.pair("Tip", money(o.tip_total));
    if (o.status === "paid") p.text("PAID", { bold: true, align: "center" });
  }
  p.feed(1);
  p.text("Thank you! Visit again.", { align: "center" });
  if (o.feedback_on && o.feedback_token) {
    const url = `${env.publicWebUrl.replace(/\/$/, "")}/f/${o.feedback_token}`;
    p.rule();
    p.text("How was your visit? Scan to rate us:", { align: "center" });
    p.qr(url, width === 58 ? 4 : 6);
    p.text(url, { align: "center" });
  }
  return p.cut().build();
}

export function testTicket(pr: Pick<Printer, "name" | "paper_width" | "stations" | "prints_bills">, outletName: string, tz: string) {
  const p = new EscPos(pr.paper_width);
  p.text("Restro OS", { big: true, bold: true, align: "center" });
  p.text("Test print", { bold: true, align: "center" });
  p.rule();
  p.pair("Printer", pr.name);
  p.pair("Outlet", outletName);
  p.pair("Paper", `${pr.paper_width} mm`);
  p.pair("KOTs", pr.stations.length ? pr.stations.join(", ") : "none");
  p.pair("Bills", pr.prints_bills ? "yes" : "no");
  p.pair("Time", at(new Date(), tz));
  p.rule();
  p.text("If you can read this, the printer is set up.", { align: "center" });
  p.text("1234567890 abcdefghij ABCDEFGHIJ", { align: "center" });
  return p.cut().build();
}

// Queue ---------------------------------------------------------------------------------------

async function queue(
  tx: Tx, pr: Printer, job: { kind: "kot" | "void" | "bill" | "test"; refId: string | null; title: string; data: Buffer }, userId: string | null,
) {
  const data = Buffer.concat(Array.from({ length: pr.copies }, () => job.data));
  return (await tx.query<{ id: string }>(
    `insert into print_jobs (tenant_id, outlet_id, printer_id, kind, ref_id, title, data, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [pr.tenant_id, pr.outlet_id, pr.id, job.kind, job.refId, job.title, data, userId],
  )).rows[0].id;
}

async function printersFor(tx: Tx, outletId: string, target: { station: string } | { bills: true }) {
  return (await tx.query<Printer>(
    "station" in target
      ? "select * from printers where outlet_id = $1 and is_active and $2 = any(stations) order by created_at"
      : "select * from printers where outlet_id = $1 and is_active and prints_bills order by created_at",
    "station" in target ? [outletId, target.station] : [outletId],
  )).rows;
}

const outletTz = async (tx: Tx, outletId: string) =>
  (await tx.query<{ timezone: string; name: string }>("select timezone, name from outlets where id = $1", [outletId])).rows[0];

async function kotData(tx: Tx, kotId: string) {
  const k = (await tx.query(
    `select k.id, k.kot_no, k.station, k.created_at, k.outlet_id, o.id as order_id, o.order_no, o.type, o.guests, o.customer_name,
            o.notes as order_notes, o.source, t.name as table_name, u.name as by_name, ot.timezone
       from kots k join orders o on o.id = k.order_id join outlets ot on ot.id = k.outlet_id
       left join dining_tables t on t.id = o.table_id left join users u on u.id = k.created_by
      where k.id = $1`,
    [kotId],
  )).rows[0];
  if (!k) throw notFound("KOT not found");
  return k as KotData & { id: string; outlet_id: string; order_id: string };
}

/** Prints a KOT on every active printer covering its station. Returns how many jobs were queued. */
export async function queueKot(tx: Tx, kotId: string, userId: string | null, opts: { reprint?: boolean } = {}) {
  const k = await kotData(tx, kotId);
  const printers = await printersFor(tx, k.outlet_id, { station: k.station });
  if (!printers.length) return 0;
  const lines = (await tx.query<Line>(
    "select qty, name, variant_name, addons, combo, notes from order_items where kot_id = $1 and status <> 'void' order by created_at, name",
    [kotId],
  )).rows;
  if (!lines.length) return 0;
  const where = k.table_name ? `Table ${k.table_name}` : `#${k.order_no}`;
  for (const pr of printers) {
    await queue(tx, pr, { kind: "kot", refId: kotId, title: `KOT ${k.kot_no} · ${k.station} · ${where}${opts.reprint ? " (reprint)" : ""}`, data: kotTicket(pr.paper_width, k, lines, opts) }, userId);
  }
  return printers.length;
}

/** Tells the kitchen that dishes already sent on a KOT were cancelled: one slip per KOT, on its station's printers. */
export async function queueVoids(tx: Tx, itemIds: string[], reason: string, userId: string | null) {
  if (!itemIds.length) return 0;
  const items = (await tx.query<Line & { kot_id: string }>(
    "select kot_id, qty, name, variant_name, addons, combo, notes from order_items where id = any($1::uuid[]) and kot_id is not null",
    [itemIds],
  )).rows;
  const byKot = new Map<string, Line[]>();
  for (const i of items) byKot.set(i.kot_id, [...(byKot.get(i.kot_id) ?? []), i]);
  const by = userId ? (await tx.query<{ name: string }>("select name from users where id = $1", [userId])).rows[0]?.name ?? null : null;
  let n = 0;
  for (const [kotId, lines] of byKot) {
    const k = await kotData(tx, kotId);
    for (const pr of await printersFor(tx, k.outlet_id, { station: k.station })) {
      await queue(tx, pr, { kind: "void", refId: kotId, title: `VOID · KOT ${k.kot_no} · ${k.station}`, data: voidTicket(pr.paper_width, k, lines, reason, by) }, userId);
      n++;
    }
  }
  return n;
}

/** Prints an order's bill on the outlet's bill printers. */
export async function queueBill(tx: Tx, order: any, userId: string | null, opts: { duplicate?: boolean } = {}) {
  const printers = await printersFor(tx, order.outlet_id, { bills: true });
  if (!printers.length) return 0;
  const { timezone } = await outletTz(tx, order.outlet_id);
  for (const pr of printers) {
    await queue(tx, pr, {
      kind: "bill", refId: order.id, title: `Bill ${order.invoice_no ?? "#" + order.order_no}${opts.duplicate ? " (duplicate)" : ""}`,
      data: billTicket(pr.paper_width, order, timezone, opts),
    }, userId);
  }
  return printers.length;
}

export async function queueTest(tx: Tx, pr: Printer, userId: string | null) {
  const o = await outletTz(tx, pr.outlet_id);
  return queue(tx, pr, { kind: "test", refId: null, title: `Test print · ${pr.name}`, data: testTicket(pr, o.name, o.timezone) }, userId);
}

/** True when the outlet has an active printer for bills. */
export async function hasBillPrinter(tx: Tx, outletId: string) {
  return !!(await tx.query("select 1 from printers where outlet_id = $1 and is_active and prints_bills limit 1", [outletId])).rows[0];
}
