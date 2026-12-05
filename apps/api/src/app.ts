import cors from "cors";
import express from "express";
import helmet from "helmet";
import { pool } from "./db.ts";
import { env } from "./env.ts";
import { errorHandler, notFound } from "./lib/http.ts";
import { adminRouter } from "./routes/admin.ts";
import { auditRouter } from "./routes/audit.ts";
import { authRouter } from "./routes/auth.ts";
import { outletsRouter } from "./routes/outlets.ts";
import { rolesRouter } from "./routes/roles.ts";
import { usersRouter } from "./routes/users.ts";
import { kdsRouter } from "./routes/kds.ts";
import { menuRouter } from "./routes/menu.ts";
import { ordersRouter } from "./routes/orders.ts";
import { publicRouter } from "./routes/public.ts";
import { reportsRouter } from "./routes/reports.ts";
import { tablesRouter } from "./routes/tables.ts";
import { paymentSettingsRouter } from "./routes/paymentSettings.ts";
import { webhooksRouter } from "./routes/webhooks.ts";
import { downloadsRouter } from "./routes/downloads.ts";
import { devicesRouter } from "./routes/devices.ts";
import { dayRouter } from "./routes/dayclose.ts";
import { analyticsRouter } from "./routes/analytics.ts";
import { feedbackPublicRouter, feedbackRouter } from "./routes/feedback.ts";
import { staffRouter } from "./routes/staff.ts";
import { offlineRouter } from "./routes/offline.ts";
import { printAgentRouter, printersRouter, printRouter } from "./routes/printing.ts";

export function createApp() {
  const app = express();
  app.set("trust proxy", "loopback");
  app.use(helmet());
  // content-disposition: so the browser can read a download's file name (PDF reports).
  app.use(cors({ origin: env.webOrigin, exposedHeaders: ["content-disposition"] }));
  // Webhooks need the raw body to check signatures, so they mount before the JSON parser.
  app.use("/webhooks", webhooksRouter);
  // Logo uploads (base64) in the Super Admin console need a little more room than everything else.
  app.use("/admin", express.json({ limit: "512kb" }));
  // Dish photo uploads (base64, already shrunk in the browser).
  app.use("/menu/items", express.json({ limit: "900kb" }));
  app.use(express.json({ limit: "100kb" }));

  app.get("/health", async (_req, res) => {
    await pool.query("select 1");
    res.json({ ok: true });
  });

  app.use("/auth", authRouter);
  app.use("/admin", adminRouter);
  app.use("/outlets", outletsRouter);
  app.use("/users", usersRouter);
  app.use("/roles", rolesRouter);
  app.use("/audit-logs", auditRouter);
  app.use("/menu", menuRouter);
  app.use("/tables", tablesRouter);
  app.use("/orders", ordersRouter);
  app.use("/kds", kdsRouter);
  app.use("/reports", reportsRouter);
  app.use("/public/feedback", feedbackPublicRouter);
  app.use("/public", publicRouter);
  app.use("/feedback", feedbackRouter);
  app.use("/staff", staffRouter);
  app.use("/offline", offlineRouter);
  app.use("/settings/payments", paymentSettingsRouter);
  app.use("/downloads", downloadsRouter);
  app.use("/devices", devicesRouter);
  app.use("/day", dayRouter);
  app.use("/analytics", analyticsRouter);
  app.use("/printers", printersRouter);
  app.use("/print/agent", printAgentRouter);
  app.use("/print", printRouter);

  app.use(() => {
    throw notFound("Route not found");
  });
  app.use(errorHandler);
  return app;
}
