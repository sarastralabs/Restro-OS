import { createServer } from "node:http";
import { createApp } from "./app.ts";
import { env } from "./env.ts";
import { attachRealtime } from "./realtime.ts";

const server = createServer(createApp());
attachRealtime(server);
server.listen(env.port, () => {
  console.log(`API listening on http://localhost:${env.port}`);
});
