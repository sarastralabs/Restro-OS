// Monthly analytics for owners and managers (reports.view): the month's report as JSON or PDF.
// The monthly email settings and sends are owner-only (settings.manage).
import { Router } from "express";
import { z } from "zod";
import { withContext } from "../db.ts";
import { assertOutlet, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { monthlyReport } from "../lib/analytics.ts";
import { requireFeature } from "../lib/entitlements.ts";
import { badRequest } from "../lib/http.ts";
import { emailConfigured } from "../lib/mailer.ts";
import { sendMonthlyReportNow } from "../lib/monthlyReports.ts";
import { monthlyReportPdf } from "../lib/reportPdf.ts";

export const analyticsRouter = Router();
analyticsRouter.use(requireAuth, requireTenantUser, requireFeature("reports"));

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month as YYYY-MM");
const query = z.object({ month, outletId: z.string().uuid().optional() });

/** The month must not be in the future, and not before 2000. */
function checkMonth(m: string) {
  const now = new Date().toISOString().slice(0, 7);
  if (m > now) throw badRequest("That month hasn't started yet");
  if (m < "2000-01") throw badRequest("Pick a later month");
}

/** One outlet (checked) or every outlet the caller works at. */
function scope(auth: NonNullable<Express.Request["auth"]>, outletId?: string) {
  if (outletId) {
    assertOutlet(auth, outletId);
    return [outletId];
  }
  return auth.outletIds;
}

analyticsRouter.get("/monthly", requirePermission("reports.view"), async (req, res) => {
  const q = query.parse(req.query);
  checkMonth(q.month);
  const auth = req.auth!;
  const report = await withContext(auth.db, (tx) => monthlyReport(tx, q.month, scope(auth, q.outletId)));
  res.json(report);
});

analyticsRouter.get("/monthly.pdf", requirePermission("reports.view"), async (req, res) => {
  const q = query.parse(req.query);
  checkMonth(q.month);
  const auth = req.auth!;
  const report = await withContext(auth.db, (tx) => monthlyReport(tx, q.month, scope(auth, q.outletId)));
  const pdf = await monthlyReportPdf(report, auth.tenantName ?? "Restaurant");
  const name = `${(auth.tenantName ?? "report").replace(/[^\w -]/g, "")} ${q.month}${q.outletId && report.outlets[0] ? " " + report.outlets[0].name.replace(/[^\w -]/g, "") : ""}.pdf`;
  res.setHeader("content-type", "application/pdf");
  res.setHeader("content-disposition", `attachment; filename="${name}"`);
  res.send(pdf);
});

const email = z.string().trim().toLowerCase().email().max(200);

/** The monthly email: on/off, recipients, and the last sends. */
analyticsRouter.get("/report-settings", requirePermission("settings.manage"), async (req, res) => {
  const auth = req.auth!;
  const data = await withContext(auth.db, async (tx) => ({
    settings: (await tx.query("select monthly_email, recipients from report_settings where tenant_id = $1", [auth.tenantId])).rows[0]
      ?? { monthly_email: false, recipients: auth.email ? [auth.email] : [] },
    deliveries: (await tx.query(
      `select d.id, d.month, d.trigger, d.recipients, d.status, d.error, d.attempts, d.created_at, d.sent_at, u.name as sent_by
         from report_deliveries d left join users u on u.id = d.created_by where d.tenant_id = $1 order by d.created_at desc limit 12`,
      [auth.tenantId],
    )).rows,
  }));
  res.json({ ...data, emailConfigured: emailConfigured() });
});

analyticsRouter.put("/report-settings", requirePermission("settings.manage"), async (req, res) => {
  const input = z.object({ monthlyEmail: z.boolean(), recipients: z.array(email).max(10) }).parse(req.body);
  const recipients = [...new Set(input.recipients)];
  if (input.monthlyEmail && !recipients.length) throw badRequest("Add at least one email address");
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    await tx.query(
      `insert into report_settings (tenant_id, monthly_email, recipients, updated_by, updated_at) values ($1, $2, $3, $4, now())
       on conflict (tenant_id) do update set monthly_email = $2, recipients = $3, updated_by = $4, updated_at = now()`,
      [auth.tenantId, input.monthlyEmail, recipients, auth.id],
    );
    await audit(tx, req, { action: "reports.monthly_email", entity: "tenant", entityId: auth.tenantId!, meta: { on: input.monthlyEmail, recipients } });
  });
  res.json({ settings: { monthly_email: input.monthlyEmail, recipients } });
});

/** Emails a month's report now, to the saved recipients (or the ones given). */
analyticsRouter.post("/report-settings/send", requirePermission("settings.manage"), async (req, res) => {
  const input = z.object({ month, recipients: z.array(email).min(1).max(10).optional() }).parse(req.body);
  checkMonth(input.month);
  const auth = req.auth!;
  if (!emailConfigured()) throw badRequest("Email is not set up on this server yet. Ask your Restro OS administrator to add SMTP settings.");
  const recipients = input.recipients ?? (await withContext(auth.db, async (tx) =>
    (await tx.query<{ recipients: string[] }>("select recipients from report_settings where tenant_id = $1", [auth.tenantId])).rows[0]?.recipients ?? []));
  if (!recipients.length) throw badRequest("Add an email address first");
  const delivery = await sendMonthlyReportNow(auth.tenantId!, input.month, recipients, auth.id);
  await withContext(auth.db, (tx) => audit(tx, req, { action: "reports.monthly_send", entity: "tenant", entityId: auth.tenantId!, meta: { month: input.month, recipients, status: delivery.status } }));
  res.status(delivery.status === "sent" ? 201 : 502).json({ delivery, error: delivery.status === "sent" ? undefined : delivery.error });
});
