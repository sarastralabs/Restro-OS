// Guest feedback rules, shared by the guest page, the dashboard and the tests.
//
// - A rating is low when any score is 2 stars or less: it opens an alert for the manager (dashboard, live, email).
// - A guest is happy when every score is 4 or more and the average is at least 4.5: the thank-you page then asks them,
//   prominently, to share it on Google. Every guest can still reach the Google link (Google's rules forbid offering
//   reviews only to happy customers).
// - Feedback is taken from the moment an order is paid until 7 days later, once per order.
import type { Tx } from "../db.ts";
import { emailConfigured, sendMail } from "./mailer.ts";
import { env } from "../env.ts";

export const FEEDBACK_DAYS = 7;
export const LOW = 2;

export interface Scores { food: number; service: number; ambience: number | null }

export const overallOf = (s: Scores) => {
  const v = [s.food, s.service, ...(s.ambience ? [s.ambience] : [])];
  return Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100;
};
export const isLow = (s: Scores) => Math.min(s.food, s.service, s.ambience ?? 5) <= LOW;
export const isHappy = (s: Scores) => Math.min(s.food, s.service, s.ambience ?? 5) >= 4 && overallOf(s) >= 4.5;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const stars = (n: number | null) => (n ? "★".repeat(n) + "☆".repeat(5 - n) : "—");

/** Emails the owner and the outlet's managers about a low rating. Silently skipped when email isn't set up. */
export async function emailLowRating(tx: Tx, feedbackId: string) {
  if (!emailConfigured()) return false;
  const f = (await tx.query(
    `select f.*, o.order_no, o.type, o.total, ot.name as outlet, ot.id as outlet_id, tn.name as restaurant, t.name as table_name, w.name as waiter
       from feedback f join orders o on o.id = f.order_id join outlets ot on ot.id = f.outlet_id join tenants tn on tn.id = f.tenant_id
       left join dining_tables t on t.id = f.table_id left join users w on w.id = f.waiter_id where f.id = $1`,
    [feedbackId],
  )).rows[0];
  if (!f) return false;
  const to = (await tx.query<{ email: string }>(
    `select distinct u.email from users u
      where u.tenant_id = $1 and u.is_active and u.email is not null
        and (u.role = 'owner' or (u.role = 'manager' and exists (select 1 from user_outlets uo where uo.user_id = u.id and uo.outlet_id = $2)))`,
    [f.tenant_id, f.outlet_id],
  )).rows.map((r) => r.email);
  if (!to.length) return false;
  const disliked = (await tx.query<{ name: string }>("select name from feedback_items where feedback_id = $1 and not liked", [feedbackId])).rows.map((r) => r.name);
  const where = f.table_name ? `Table ${f.table_name}` : f.type === "takeaway" ? "Takeaway" : "Delivery";
  const lines = [
    `Food: ${stars(f.food)}`, `Service: ${stars(f.service)}`, ...(f.ambience ? [`Ambience: ${stars(f.ambience)}`] : []),
    `${where} · order #${f.order_no} · ₹${Number(f.total).toFixed(0)}${f.waiter ? ` · served by ${f.waiter}` : ""}`,
    ...(disliked.length ? [`Didn't like: ${disliked.join(", ")}`] : []),
    ...(f.comment ? [`"${f.comment}"`] : []),
    ...(f.guest_name || f.guest_phone ? [`Guest: ${[f.guest_name, f.guest_phone].filter(Boolean).join(", ")}`] : []),
  ];
  await sendMail({
    to,
    subject: `Low rating at ${f.outlet}: ${where}, order #${f.order_no}`,
    text: [`A guest at ${f.restaurant} · ${f.outlet} left a low rating.`, "", ...lines, "", `Follow up and resolve it: ${env.publicWebUrl}/dashboard → Feedback`].join("\n"),
    html: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#191919;max-width:520px">
      <h3 style="margin:0 0 8px">Low rating at ${esc(f.outlet)}</h3>
      <p style="margin:0 0 12px;color:#666">${esc(f.restaurant)}</p>
      ${lines.map((l) => `<p style="margin:4px 0">${esc(l)}</p>`).join("")}
      <p style="margin:16px 0"><a href="${esc(env.publicWebUrl)}/dashboard">Open the dashboard</a> → Feedback to follow up and resolve it.</p></div>`,
  });
  await tx.query("update feedback set alert_emailed_at = now() where id = $1", [feedbackId]);
  return true;
}
