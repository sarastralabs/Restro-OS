import { createServer } from "node:http";
import { createApp } from "./app.ts";
import { env } from "./env.ts";
import { attachRealtime } from "./realtime.ts";
import { startMonthlyReports } from "./lib/monthlyReports.ts";

const server = createServer(createApp());
attachRealtime(server);
server.listen(env.port, () => {
  console.log(`API listening on http://localhost:${env.port}`);
});
// Monthly report emails (does nothing until SMTP_URL is set).
startMonthlyReports();
