// The monthly report as a PDF (A4): headline figures against last month and last year, 12-month trend, outlets,
// channels, payment methods, best and worst dishes, peak hours and weekdays.
// The built-in PDF fonts have no rupee sign, so amounts print as "Rs." with Indian digit grouping.
import PDFDocument from "pdfkit";
import { change, type MonthlyReport } from "./analytics.ts";

const INK = "#191919";
const INK2 = "#666666";
const GRID = "#e7e7e7";
const AXIS = "#c2c2c2";
const ACCENT = "#257de0";
const CONTEXT = "#a3a3a3";
const UP = "#006c10";
const DOWN = "#b42318";

const rs = (n: number) => "Rs. " + new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(n));
const num = (n: number) => new Intl.NumberFormat("en-IN").format(n);
const pct = (v: number | null) => (v === null ? "-" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const CHANNEL: Record<string, string> = { dine_in: "Dine-in", takeaway: "Takeaway", delivery: "Delivery" };
const METHOD: Record<string, string> = { cash: "Cash", upi: "UPI", card: "Card", online: "Online (Razorpay)" };
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function monthlyReportPdf(r: MonthlyReport, restaurant: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 40, info: { Title: `${restaurant} · ${r.periods.cur.label}`, Author: "Restro OS" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  const left = 40;
  const width = doc.page.width - 80;
  const ensure = (h: number) => {
    if (doc.y + h > doc.page.height - 50) doc.addPage();
  };
  // A heading never sits alone at the foot of a page: it needs room for itself and the first rows below it.
  const heading = (t: string) => {
    ensure(110);
    doc.moveDown(0.8).font("Helvetica-Bold").fontSize(12).fillColor(INK).text(t, left, doc.y);
    doc.moveDown(0.3);
  };

  /** A table: columns with width share and alignment; delta columns colour their sign. */
  type Cell = string | number | { text: string; invert: true };
  const cellText = (v: Cell) => (typeof v === "object" ? v.text : String(v));
  const table = (cols: { title: string; w: number; align?: "left" | "right"; delta?: boolean }[], rows: Cell[][]) => {
    const total = cols.reduce((s, c) => s + c.w, 0);
    const xs: number[] = [];
    let x = left;
    for (const c of cols) { xs.push(x); x += (c.w / total) * width; }
    const ws = cols.map((c) => (c.w / total) * width - 6);
    ensure(30 + Math.min(rows.length, 4) * 15);
    let y = doc.y;
    // Headers may take two lines; the row below starts under the tallest.
    doc.font("Helvetica").fontSize(7.5);
    const headH = Math.max(...cols.map((c, i) => doc.heightOfString(c.title.toUpperCase(), { width: ws[i] })));
    doc.fillColor(INK2);
    cols.forEach((c, i) => doc.text(c.title.toUpperCase(), xs[i], y + headH - doc.heightOfString(c.title.toUpperCase(), { width: ws[i] }), { width: ws[i], align: c.align ?? "left" }));
    y += headH + 3;
    doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.5).strokeColor(GRID).stroke();
    y += 4;
    if (!rows.length) {
      doc.font("Helvetica").fontSize(8.5).fillColor(INK2).text(emptyNote, left, y, { width });
      y += 15;
    }
    for (const row of rows) {
      doc.fontSize(8.5);
      const h = Math.max(11, ...row.map((v, i) => doc.font(i === 0 ? "Helvetica-Bold" : "Helvetica").heightOfString(cellText(v), { width: ws[i] }))) + 4;
      if (y + h > doc.page.height - 50) { doc.addPage(); y = doc.y; }
      row.forEach((v, i) => {
        const s = cellText(v);
        const c = cols[i];
        const rise = s.startsWith("+"), fall = s.startsWith("-") && s !== "-";
        const bad = typeof v === "object" && v.invert;
        doc.font(i === 0 ? "Helvetica-Bold" : "Helvetica").fontSize(8.5)
          .fillColor(c.delta && rise ? (bad ? DOWN : UP) : c.delta && fall ? (bad ? UP : DOWN) : INK)
          .text(s, xs[i], y, { width: ws[i], align: c.align ?? "left" });
      });
      y += h;
    }
    emptyNote = "Nothing to show.";
    doc.x = left;
    doc.y = y + 2;
  };
  let emptyNote = "Nothing to show.";

  /** Columns from one baseline; the highlighted bar in the accent, the rest in the context gray. */
  const columns = (bars: { label: string; value: number; highlight?: boolean; valueLabel?: string }[], h = 110, scale: (n: number) => string = rs) => {
    ensure(h + 34);
    const top = doc.y + 6;
    const base = top + h;
    const max = Math.max(1, ...bars.map((b) => b.value));
    const gutter = 62; // scale labels sit left of the plot, never on a bar
    const plotLeft = left + gutter;
    const slot = (width - gutter) / bars.length;
    const bw = Math.min(24, slot * 0.6);
    for (const f of [0.5, 1]) {
      const gy = base - h * f;
      doc.moveTo(plotLeft, gy).lineTo(left + width, gy).lineWidth(0.5).strokeColor(GRID).stroke();
      doc.font("Helvetica").fontSize(6.5).fillColor(INK2).text(scale(max * f), left, gy - 3, { width: gutter - 6, align: "right" });
    }
    bars.forEach((b, i) => {
      const bh = (b.value / max) * (h - 12);
      const x = plotLeft + slot * i + (slot - bw) / 2;
      if (bh > 0) {
        const r = Math.min(3, bh / 2, bw / 2);
        doc.roundedRect(x, base - bh, bw, bh, r).fill(b.highlight ? ACCENT : CONTEXT);
        doc.rect(x, base - Math.min(bh, r), bw, Math.min(bh, r)).fill(b.highlight ? ACCENT : CONTEXT); // square at the baseline
      }
      if (b.valueLabel) doc.font("Helvetica-Bold").fontSize(7).fillColor(INK).text(b.valueLabel, x - 20, base - bh - 10, { width: bw + 40, align: "center" });
      doc.font("Helvetica").fontSize(6.5).fillColor(INK2).text(b.label, plotLeft + slot * i, base + 4, { width: slot, align: "center" });
    });
    doc.moveTo(plotLeft, base).lineTo(left + width, base).lineWidth(0.75).strokeColor(AXIS).stroke();
    doc.x = left;
    doc.y = base + 18;
  };

  const { cur, prev, ly } = r.totals;
  const P = r.periods;

  // Header
  doc.font("Helvetica-Bold").fontSize(18).fillColor(INK).text(restaurant, left, 40);
  doc.font("Helvetica").fontSize(11).fillColor(INK2).text(r.partial ? `Month to date · ${P.cur.label}` : `Monthly report · ${P.cur.label}`);
  doc.fontSize(8).text(`${r.outlets.map((o) => o.name).join(", ")} · compared with ${P.prev.label} and ${P.ly.label} · sales are paid orders by business day, incl. GST`);

  // Headline figures
  heading("Headline");
  // For discounts and cancellations a rise is bad news: their changes are coloured the other way round.
  const kpi = (name: string, a: number, b: number, c: number, fmt: (n: number) => string, invert = false): Cell[] => {
    const d = (v: string): Cell => (invert ? { text: v, invert: true } : v);
    return [name, fmt(a), fmt(b), d(pct(change(a, b))), fmt(c), d(pct(change(a, c)))];
  };
  table(
    [{ title: "", w: 3 }, { title: P.cur.label, w: 2.2, align: "right" }, { title: P.prev.label, w: 2.2, align: "right" }, { title: "vs last month", w: 1.6, align: "right", delta: true },
      { title: P.ly.label, w: 2.2, align: "right" }, { title: "vs last year", w: 1.6, align: "right", delta: true }],
    [
      kpi("Net sales", cur.netSales, prev.netSales, ly.netSales, rs),
      kpi("Paid orders", cur.orders, prev.orders, ly.orders, num),
      kpi("Average bill", cur.avgBill, prev.avgBill, ly.avgBill, rs),
      kpi("Sales per guest (dine-in)", cur.perCover, prev.perCover, ly.perCover, rs),
      kpi("Guests (dine-in)", cur.guests, prev.guests, ly.guests, num),
      kpi("Discounts", cur.discounts, prev.discounts, ly.discounts, rs, true),
      kpi("GST collected", cur.tax, prev.tax, ly.tax, rs),
      kpi("Cancelled orders", cur.cancelled, prev.cancelled, ly.cancelled, num, true),
    ],
  );

  heading("Net sales, last 12 months");
  columns(r.trend.map((t, i) => ({ label: t.label, value: t.sales, highlight: i === r.trend.length - 1, valueLabel: i === r.trend.length - 1 ? rs(t.sales) : undefined })));

  heading("Outlets");
  table(
    [{ title: "Outlet", w: 3 }, { title: "Net sales", w: 2, align: "right" }, { title: "vs last month", w: 1.5, align: "right", delta: true }, { title: "vs last year", w: 1.5, align: "right", delta: true },
      { title: "Orders", w: 1.2, align: "right" }, { title: "Avg bill", w: 1.6, align: "right" }, { title: "Table turns/day", w: 1.6, align: "right" }, { title: "Avg dine-in time", w: 1.6, align: "right" }],
    r.byOutlet.map((o) => [o.name, rs(o.sales), pct(change(o.sales, o.prevSales)), pct(change(o.sales, o.lySales)), num(o.orders), rs(o.avgBill),
      o.turnover === null ? "-" : o.turnover.toFixed(2), o.avgDiningMinutes === null ? "-" : `${o.avgDiningMinutes} min`]),
  );

  heading("Channels");
  table(
    [{ title: "Channel", w: 3 }, { title: "Net sales", w: 2, align: "right" }, { title: "Orders", w: 1.4, align: "right" }, { title: "Share", w: 1.2, align: "right" },
      { title: "vs last month", w: 1.6, align: "right", delta: true }, { title: "vs last year", w: 1.6, align: "right", delta: true }],
    r.byChannel.map((c) => [CHANNEL[c.type] ?? c.type, rs(c.sales), num(c.orders), cur.netSales ? `${((c.sales / cur.netSales) * 100).toFixed(0)}%` : "-", pct(change(c.sales, c.prevSales)), pct(change(c.sales, c.lySales))]),
  );

  heading("Payment methods");
  const paidTotal = r.byPayment.reduce((s, p) => s + p.amount, 0);
  table(
    [{ title: "Method", w: 3 }, { title: "Collected", w: 2, align: "right" }, { title: "Payments", w: 1.4, align: "right" }, { title: "Share", w: 1.2, align: "right" },
      { title: "vs last month", w: 1.6, align: "right", delta: true }, { title: "vs last year", w: 1.6, align: "right", delta: true }],
    r.byPayment.map((p) => [METHOD[p.method] ?? p.method, rs(p.amount), num(p.count), paidTotal ? `${((p.amount / paidTotal) * 100).toFixed(0)}%` : "-", pct(change(p.amount, p.prevAmount)), pct(change(p.amount, p.lyAmount))]),
  );

  heading("Best dishes (by sales)");
  table(
    [{ title: "Dish", w: 4 }, { title: "Sales", w: 2, align: "right" }, { title: "Qty", w: 1.2, align: "right" }, { title: "Qty last month", w: 1.6, align: "right" }],
    r.bestDishes.map((d) => [d.name, rs(d.sales), num(d.qty), num(d.prevQty)]),
  );
  heading("Slowest dishes");
  emptyNote = "Not enough history yet: dishes count here once they have been on the menu for 7 days.";
  table(
    [{ title: "Dish", w: 4 }, { title: "Category", w: 2.4, align: "left" }, { title: "Qty", w: 1.2, align: "right" }, { title: "Sales", w: 1.8, align: "right" }],
    r.worstDishes.map((d) => [d.name, d.category ?? "-", num(d.qty), rs(d.sales)]),
  );

  heading("Busiest hours (orders)");
  const peakHour = r.byHour.reduce((a, b) => (b.orders > a.orders ? b : a), r.byHour[0]);
  const hours = r.byHour.filter((h) => h.hour >= 6 || h.orders > 0);
  columns(hours.map((h) => ({ label: String(h.hour), value: h.orders, highlight: h.hour === peakHour.hour && h.orders > 0, valueLabel: h.hour === peakHour.hour && h.orders > 0 ? `${h.orders}` : undefined })), 80,
    (n) => `${Math.round(n)} orders`);

  heading("Weekdays");
  table(
    [{ title: "Day", w: 2 }, { title: "Net sales", w: 2, align: "right" }, { title: "Orders", w: 1.4, align: "right" }, { title: r.partial ? "Days so far" : "Days in month", w: 1.6, align: "right" }, { title: "Average per day", w: 2, align: "right" }],
    r.byWeekday.map((d) => [DOW[d.dow], rs(d.sales), num(d.orders), num(d.days), rs(d.avgSales)]),
  );

  doc.moveDown(1).font("Helvetica").fontSize(7).fillColor(INK2)
    .text(`Generated by Restro OS on ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST.`, left);
  doc.end();
  return done;
}
