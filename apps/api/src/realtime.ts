// Live updates: staff screens join a room per outlet, guests join a room per table.
// Events only say "something changed"; clients refetch through the normal (RLS-protected) API.
import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import type { LiveEvent } from "@ros/shared";
import { withContext, withoutContext } from "./db.ts";
import { loadSessionUser } from "./lib/auth.ts";
import { verifyToken } from "./lib/security.ts";
import { env } from "./env.ts";

let io: Server | null = null;

export function attachRealtime(server: HttpServer) {
  io = new Server(server, { cors: { origin: env.webOrigin }, path: "/live" });

  io.use(async (socket, next) => {
    try {
      const { token, qrToken } = socket.handshake.auth as { token?: string; qrToken?: string };
      if (token) {
        const claims = verifyToken(token);
        const user = await withContext({ tenantId: claims.tid, isSuperAdmin: false }, (tx) => loadSessionUser(tx, claims.sub));
        if (!user || !user.tenantId) return next(new Error("unauthorized"));
        const outlets = claims.oid ? user.outletIds.filter((o) => o === claims.oid) : user.outletIds;
        for (const id of outlets) socket.join(`outlet:${id}`);
        return next();
      }
      if (qrToken && /^[a-f0-9]{24}$/.test(qrToken)) {
        const row = await withoutContext(async (tx) => (await tx.query("select * from public_table_by_token($1)", [qrToken])).rows[0]);
        if (!row) return next(new Error("unknown table"));
        socket.join(`table:${row.table_id}`);
        return next();
      }
      next(new Error("unauthorized"));
    } catch {
      next(new Error("unauthorized"));
    }
  });
}

export function publish(event: LiveEvent) {
  if (!io) return;
  io.to(`outlet:${event.outletId}`).emit("live", event);
  if (event.tableId) io.to(`table:${event.tableId}`).emit("live", { kind: event.kind, orderId: event.orderId });
}
