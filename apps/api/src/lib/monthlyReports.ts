// The monthly report email: last month's report as a PDF, with the headline figures in the message.
// Sent automatically from 08:00 on the 1st (restaurant's time zone) to the owner's chosen addresses, once per month,
// with up to 3 tries an hour apart. Owners can also send any month by hand.
import { withContext } from "../db.ts";
import { env } from "../env.ts";
import { change, monthlyReport, type MonthlyReport } from "./analytics.ts";
import { loadEntitlements } from "./entitlements.ts";
import { emailConfigured, sendMail } from "./mailer.ts";
import { monthlyReportPdf } from "./reportPdf.ts";

const SUPER = { tenantId: null, isSuperAdmin: true } as const;
const rs = (n: number) => "₹" + new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(n));
const pct = (v: number | null) => (v === null ? "no data" : `${v > 0 ? "+" : ""}${v.toFixed(1)}%`);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** The month before the given date, as YYYY-MM. */
export function previousMonth(isoDate: string) {
  const [y, m] = isoDate.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

export function reportEmail(r: MonthlyReport, restaurant: string) {
  const { cur, prev, ly } = r.totals;
  const topOutlet = [...r.byOutlet].sort((a, b) => b.sales - a.sales)[0];
  const best = r.bestDishes[0];
  const busiest = [...r.byWeekday].sort((a, b) => b.avgSales - a.avgSales)[0];
  const DOW = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const rows: [string, string, string, string][] = [
    ["Net sales", rs(cur.netSales), pct(change(cur.netSales, prev.netSales)), pct(change(cur.netSales, ly.netSales))],
    ["Paid orders", String(cur.orders), pct(change(cur.orders, prev.orders)), pct(change(cur.orders, ly.orders))],
    ["Average bill", rs(cur.avgBill), pct(change(cur.avgBill, prev.avgBill)), pct(change(cur.avgBill, ly.avgBill))],
  ];
  const facts = [
    r.byOutlet.length > 1 && topOutlet ? `Top outlet: ${topOutlet.name} (${rs(topOutlet.sales)})` : null,
    best ? `Best-selling dish: ${best.name} (${best.qty} sold, ${rs(best.sales)})` : null,
    busiest && busiest.avgSales > 0 ? `Busiest weekday: ${DOW[busiest.dow]} (${rs(busiest.avgSales)} a day on average)` : null,
  ].filter(Boolean) as string[];
  const subject = `${restaurant}: ${r.periods.cur.label} report · ${rs(cur.netSales)} net sales`;
  const td = 'style="padding:6px 10px;border-bottom:1px solid #e7e7e7"';
  const html = `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#191919;max-width:560px">
  <h2 style="margin:0 0 4px">${esc(restaurant)}</h2>
  <p style="margin:0 0 16px;color:#666">${esc(r.periods.cur.label)} · ${esc(r.outlets.map((o) => o.name).join(", "))}</p>
  <table style="border-collapse:collapse;width:100%;font-size:14px">
    <tr style="color:#666;font-size:12px"><td ${td}></td><td ${td} align="right">${esc(r.periods.cur.label)}</td><td ${td} align="right">vs last month</td><td ${td} align="right">vs last year</td></tr>
    ${rows.map(([a, b, c, d]) => `<tr><td ${td}><b>${a}</b></td><td ${td} align="right">${b}</td><td ${td} align="right">${c}</td><td ${td} align="right">${d}</td></tr>`).join("")}
  </table>
  ${facts.length ? `<ul style="padding-left:18px;margin:16px 0">${facts.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}
  <p style="margin:16px 0">The full report is attached as a PDF. For more detail, open <a href="${esc(env.publicWebUrl)}/dashboard">the dashboard</a> → Monthly.</p>
  <p style="color:#999;font-size:12px">Sent by Restro OS. The owner can change who receives this under Dashboard → Monthly → Monthly email.</p>
</div>`;
  const text = [`${restaurant} · ${r.periods.cur.label}`, "", ...rows.map(([a, b, c, d]) => `${a}: ${b} (vs last month ${c}, vs last year ${d})`), "", ...facts, "", "The full report is attached as a PDF."].join("\n");
  return { subject, html, text };
}

/** Builds and emails one month's report for a restaurant (all its active outlets). Returns the delivery outcome. */
export async function deliverMonthlyReport(tenantId: string, month: string, recipients: string[]) {
  const ctx = { tenantId, isSuperAdmin: false };
  const { report, restaurant } = await withContext(ctx, async (tx) => {
    const t = (await tx.query<{ name: string }>("select name from tenants where id = $1", [tenantId])).rows[0];
    const outlets = (await tx.query<{ id: string }>("select id from outlets where tenant_id = $1 and is_active", [tenantId])).rows.map((o) => o.id);
    return { restaurant: t.name, report: await monthlyReport(tx, month, outlets) };
  });
  const pdf = await monthlyReportPdf(report, restaurant);
  const mail = reportEmail(report, restaurant);
  await sendMail({ to: recipients, ...mail, attachments: [{ filename: `${restaurant.replace(/[^\w -]/g, "")} ${month} report.pdf`, content: pdf, contentType: "application/pdf" }] });
}

async function attempt(deliveryId: string, tenantId: string, month: string, recipients: string[]) {
  try {
    await deliverMonthlyReport(tenantId, month, recipients);
    await withContext(SUPER, (tx) => tx.query("update report_deliveries set status = 'sent', sent_at = now(), error = null where id = $1", [deliveryId]));
  } catch (e) {
    await withContext(SUPER, (tx) => tx.query("update report_deliveries set status = 'failed', error = $2 where id = $1", [deliveryId, String((e as Error).message).slice(0, 300)]));
  }
}

/**
 * One round of the scheduler: every restaurant with the monthly email on gets last month's report once, from
 * 08:00 on the 1st in its own time zone (its first outlet's). Failed sends are tried again after an hour, 3 times in all.
 */
export async function runMonthlyReports(now = new Date()) {
  if (!emailConfigured()) return { sent: 0 };
  const due = await withContext(SUPER, async (tx) =>
    (await tx.query<{ tenant_id: string; recipients: string[]; timezone: string }>(
      `select s.tenant_id, s.recipients,
              coalesce((select o.timezone from outlets o where o.tenant_id = s.tenant_id order by o.outlet_no limit 1), 'Asia/Kolkata') as timezone
         from report_settings s join tenants t on t.id = s.tenant_id
        where s.monthly_email and cardinality(s.recipients) > 0 and t.status = 'active'`,
    )).rows);
  let sent = 0;
  for (const t of due) {
    const local = new Date(now.toLocaleString("en-US", { timeZone: t.timezone }));
    if (local.getHours() < 8 && local.getDate() === 1) continue;
    const ent = await withContext(SUPER, (tx) => loadEntitlements(tx, t.tenant_id));
    if (!ent?.features.reports) continue;
    const isoLocal = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, "0")}-01`;
    const month = previousMonth(isoLocal);
    const claimed = await withContext(SUPER, async (tx) =>
      (await tx.query<{ id: string }>(
        `insert into report_deliveries (tenant_id, month, trigger, recipients, status) values ($1, $2, 'auto', $3, 'sending')
         on conflict (tenant_id, month) where trigger = 'auto' do update set status = 'sending', attempts = report_deliveries.attempts + 1,
                created_at = now(), recipients = excluded.recipients
          where report_deliveries.status = 'failed' and report_deliveries.attempts < 3 and report_deliveries.created_at < now() - interval '1 hour'
         returning id`,
        [t.tenant_id, month, t.recipients],
      )).rows[0]);
    if (!claimed) continue;
    await attempt(claimed.id, t.tenant_id, month, t.recipients);
    sent++;
  }
  return { sent };
}

/** Starts the scheduler in the API process: a round every 15 minutes. */
export function startMonthlyReports() {
  const tick = () => runMonthlyReports().catch((e) => console.error("monthly reports:", e));
  setTimeout(tick, 30_000);
  return setInterval(tick, 15 * 60 * 1000);
}

/** A send by hand (owner): logged like the automatic one, but never counts as the month's automatic send. */
export async function sendMonthlyReportNow(tenantId: string, month: string, recipients: string[], userId: string) {
  const id = await withContext({ tenantId, isSuperAdmin: false }, async (tx) =>
    (await tx.query<{ id: string }>(
      "insert into report_deliveries (tenant_id, month, trigger, recipients, status, created_by) values ($1, $2, 'manual', $3, 'sending', $4) returning id",
      [tenantId, month, recipients, userId],
    )).rows[0].id);
  await attempt(id, tenantId, month, recipients);
  return withContext({ tenantId, isSuperAdmin: false }, async (tx) => (await tx.query("select * from report_deliveries where id = $1", [id])).rows[0]);
}
