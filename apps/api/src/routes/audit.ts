import { Router } from "express";
import { z } from "zod";
import { withContext } from "../db.ts";
import { requireAuth, requirePermission } from "../lib/auth.ts";

export const auditRouter = Router();
auditRouter.use(requireAuth, requirePermission("audit.view"));

auditRouter.get("/", async (req, res) => {
  const auth = req.auth!;
  const limit = z.coerce.number().int().min(1).max(200).default(50).parse(req.query.limit);
  const logs = await withContext(auth.db, async (tx) => {
    const scopeAll = auth.role === "owner" || auth.role === "super_admin";
    const { rows } = await tx.query(
      `select a.id, a.tenant_id, a.outlet_id, a.action, a.entity, a.entity_id, a.meta, a.created_at,
              a.actor_role, u.name as actor_name, t.name as tenant_name
         from audit_logs a
         left join users u on u.id = a.actor_user_id
         left join tenants t on t.id = a.tenant_id
        where $1::boolean or a.outlet_id = any($2::uuid[]) or a.actor_user_id = $3
        order by a.created_at desc
        limit $4`,
      [scopeAll, auth.outletIds, auth.id, limit],
    );
    return rows;
  });
  res.json({ logs });
});
