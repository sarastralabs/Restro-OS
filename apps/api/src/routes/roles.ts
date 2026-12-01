// Owners can fine-tune what each role may do in their restaurant.
import { Router } from "express";
import { z } from "zod";
import { PERMISSIONS, ROLE_DEFAULT_PERMISSIONS, TENANT_ROLES, type TenantRole } from "@ros/shared";
import { withContext } from "../db.ts";
import { requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { badRequest } from "../lib/http.ts";

export const rolesRouter = Router();
rolesRouter.use(requireAuth, requireTenantUser);

const TENANT_PERMISSIONS = PERMISSIONS.filter((p) => !p.startsWith("platform."));

rolesRouter.get("/", async (req, res) => {
  const auth = req.auth!;
  const overrides = await withContext(auth.db, async (tx) =>
    (await tx.query<{ role: TenantRole; permissions: string[] }>("select role, permissions from role_permissions")).rows,
  );
  const roles = TENANT_ROLES.map((role) => {
    const o = overrides.find((r) => r.role === role);
    return { role, permissions: o?.permissions ?? ROLE_DEFAULT_PERMISSIONS[role], customised: !!o };
  });
  res.json({ roles, available: TENANT_PERMISSIONS });
});

rolesRouter.put("/:role", requirePermission("settings.manage"), async (req, res) => {
  const role = z.enum(TENANT_ROLES).parse(req.params.role);
  if (role === "owner") throw badRequest("Owner permissions cannot be reduced");
  const { permissions, reset } = z
    .object({ permissions: z.array(z.enum(TENANT_PERMISSIONS as [string, ...string[]])).default([]), reset: z.boolean().optional() })
    .parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    if (reset) {
      await tx.query("delete from role_permissions where tenant_id = $1 and role = $2", [auth.tenantId, role]);
    } else {
      await tx.query(
        `insert into role_permissions (tenant_id, role, permissions) values ($1, $2, $3)
         on conflict (tenant_id, role) do update set permissions = excluded.permissions, updated_at = now()`,
        [auth.tenantId, role, [...new Set(permissions)]],
      );
    }
    await audit(tx, req, { action: "role.permissions", entity: "role", entityId: role, meta: { permissions, reset: !!reset } });
  });
  res.json({ ok: true });
});
