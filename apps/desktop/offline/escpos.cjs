// ESC/POS tickets for the offline counter: a line-for-line port of the API's builder (apps/api/src/lib/escpos.ts) and
// its KOT and bill layouts (apps/api/src/lib/printing.ts), so a ticket printed offline looks exactly like one printed
// online. The API's tests compare the bytes of both on the same orders (apps/api/test/offline.test.ts).

const ESC = 0x1b;
const GS = 0x1d;
const columnsFor = (width) => (width === 58 ? 32 : 48);

function toAscii(text) {
  return String(text)
    .replace(/₹/g, "Rs.")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7e\n]/g, "?");
}

function wrap(text, width) {
  const out = [];
  for (const para of text.split("\n")) {
    const indent = para.match(/^ */)[0].slice(0, Math.max(0, width - 8));
    const room = width - indent.length;
    let line = "";
    const push = (l) => out.push(indent + l);
    for (const word of para.split(/\s+/).filter(Boolean)) {
      if (!line) line = word;
      else if (line.length + 1 + word.length <= room) line += " " + word;
      else { push(line); line = word; }
      while (line.length > room) { push(line.slice(0, room)); line = line.slice(room); }
    }
    push(line);
  }
  return out;
}

class EscPos {
  constructor(width = 80) {
    this.width = width;
    this.cols = columnsFor(width);
    this.parts = [];
    this.raw(ESC, 0x40);
  }
  raw(...bytes) { this.parts.push(Buffer.from(bytes)); return this; }
  write(text) { this.parts.push(Buffer.from(toAscii(text), "latin1")); return this; }
  align(a) { return this.raw(ESC, 0x61, a === "left" ? 0 : a === "center" ? 1 : 2); }
  bold(on) { return this.raw(ESC, 0x45, on ? 1 : 0); }
  size(n) { return this.raw(GS, 0x21, n === 2 ? 0x11 : 0x00); }
  text(text, opts = {}) {
    const cols = opts.big ? Math.floor(this.cols / 2) : this.cols;
    if (opts.align) this.align(opts.align);
    if (opts.bold) this.bold(true);
    if (opts.big) this.size(2);
    for (const l of wrap(toAscii(text), cols)) this.write(l + "\n");
    if (opts.big) this.size(1);
    if (opts.bold) this.bold(false);
    if (opts.align) this.align("left");
    return this;
  }
  pair(left, right, opts = {}) {
    const cols = opts.big ? Math.floor(this.cols / 2) : this.cols;
    const r = toAscii(right);
    const lefts = wrap(toAscii(left), Math.max(1, cols - r.length - 1));
    if (opts.bold) this.bold(true);
    if (opts.big) this.size(2);
    lefts.forEach((l, i) => {
      const end = i === lefts.length - 1 ? r : "";
      this.write(l + " ".repeat(Math.max(1, cols - l.length - end.length)) + end + "\n");
    });
    if (opts.big) this.size(1);
    if (opts.bold) this.bold(false);
    return this;
  }
  rule(ch = "-") { return this.write(ch.repeat(this.cols) + "\n"); }
  feed(lines = 1) { return this.raw(ESC, 0x64, Math.min(lines, 10)); }
  cut() { return this.feed(4).raw(GS, 0x56, 0x42, 0x00); }
  build() { return Buffer.concat(this.parts); }
}

const money = (n) => Number(n).toFixed(2);
const at = (d, tz) => new Date(d).toLocaleString("en-IN", { timeZone: tz, dateStyle: "short", timeStyle: "short" });
const TYPE_LABEL = { dine_in: "Dine-in", takeaway: "Takeaway", delivery: "Delivery" };

function lineDetails(p, l, indent = "   ") {
  if (l.variant_name) p.text(`${indent}(${l.variant_name})`);
  for (const a of l.addons || []) p.text(`${indent}+ ${a.name}`);
  for (const c of l.combo || []) p.text(`${indent}- ${c.group}: ${c.name}`);
  if (l.notes) p.text(`${indent}>> ${l.notes}`, { bold: true });
}

function kotTicket(width, k, lines, opts = {}) {
  const big = width === 80;
  const p = new EscPos(width);
  p.text(`KOT ${k.kot_no}`, { big: true, bold: true, align: "center" });
  p.text(k.station.toUpperCase(), { bold: true, align: "center" });
  if (opts.reprint) p.text("** REPRINT **", { bold: true, align: "center" });
  p.rule();
  p.pair(k.table_name ? `Table ${k.table_name}` : TYPE_LABEL[k.type] || k.type, `#${k.order_no}`, { bold: true, big });
  p.pair(at(k.created_at, k.timezone), k.guests ? `${k.guests} guests` : "");
  p.text(k.source === "qr" ? "QR order" : `By: ${k.by_name || "-"}`);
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

function billTicket(width, o, tz, opts = {}) {
  const p = new EscPos(width);
  p.text(o.tenant_name, { bold: true, align: "center", big: width === 80 });
  p.text(o.outlet_name, { align: "center" });
  if (o.outlet_address) p.text(o.outlet_address, { align: "center" });
  if (o.outlet_gstin) p.text(`GSTIN ${o.outlet_gstin}`, { align: "center" });
  p.text("TAX INVOICE", { bold: true, align: "center" });
  if (opts.duplicate) p.text("DUPLICATE", { align: "center" });
  p.rule();
  p.pair(`Bill ${o.invoice_no || "-"}`, `#${o.order_no}`);
  p.pair(o.table_name ? `Table ${o.table_name}` : TYPE_LABEL[o.type] || o.type, at(o.billed_at || o.created_at, tz));
  if (o.customer_name) p.text(`Customer: ${o.customer_name}`);
  p.rule();
  const lines = o.items.filter((i) => i.status !== "void" && i.status !== "pending");
  for (const i of lines) {
    const addons = (i.addons || []).reduce((s, a) => s + Number(a.price), 0);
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
  const payments = o.payments.filter((x) => x.status === "captured");
  if (payments.length) {
    p.rule();
    for (const x of payments) p.pair(String(x.method).toUpperCase(), money(x.amount));
    if (Number(o.tip_total) > 0) p.pair("Tip", money(o.tip_total));
    if (o.status === "paid") p.text("PAID", { bold: true, align: "center" });
  }
  p.feed(1);
  p.text("Thank you! Visit again.", { align: "center" });
  return p.cut().build();
}

module.exports = { EscPos, toAscii, wrap, kotTicket, billTicket };
