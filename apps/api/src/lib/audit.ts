import type { Request } from "express";
import type { Tx } from "../db.ts";

export async function audit(
  tx: Tx,
  req: Request,
  entry: { action: string; entity?: string; entityId?: string; tenantId?: string | null; outletId?: string | null; meta?: object },
) {
  const auth = req.auth;
  await tx.query(
    `insert into audit_logs (tenant_id, outlet_id, actor_user_id, actor_role, action, entity, entity_id, meta, ip)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      entry.tenantId !== undefined ? entry.tenantId : (auth?.tenantId ?? null),
      entry.outletId ?? null,
      auth?.id ?? null,
      auth?.role ?? null,
      entry.action,
      entry.entity ?? null,
      entry.entityId ?? null,
      JSON.stringify(entry.meta ?? {}),
      req.ip ?? null,
    ],
  );
}
