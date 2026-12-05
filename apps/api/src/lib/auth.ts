import type { NextFunction, Request, Response } from "express";
import {
  ROLE_DEFAULT_PERMISSIONS,
  type Permission,
  type Role,
  type SessionUser,
} from "@ros/shared";
import type { FeatureKey } from "@ros/shared";
import { withContext, type DbContext, type Tx } from "../db.ts";
import { loadBranding, loadEntitlements } from "./entitlements.ts";
import { forbidden, unauthorized } from "./http.ts";
import { verifyToken } from "./security.ts";

export interface AuthContext extends SessionUser {
  /** Outlet a PIN session is locked to. */
  sessionOutletId: string | null;
  db: DbContext;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

/** Loads the signed-in user fresh from the database so deactivation and suspension apply at once. */
export async function loadSessionUser(tx: Tx, userId: string): Promise<SessionUser | null> {
  const { rows } = await tx.query(
    `select u.id, u.name, u.email, u.role, u.staff_code, u.tenant_id, u.is_active,
            t.name as tenant_name, t.slug as tenant_slug, t.status as tenant_status,
            coalesce((select array_agg(uo.outlet_id) from user_outlets uo where uo.user_id = u.id), '{}') as outlet_ids,
            (select rp.permissions from role_permissions rp where rp.tenant_id = u.tenant_id and rp.role = u.role) as perm_override
       from users u
       left join tenants t on t.id = u.tenant_id
      where u.id = $1`,
    [userId],
  );
  const u = rows[0];
  if (!u || !u.is_active) return null;
  if (u.tenant_id && u.tenant_status !== "active") return null;

  let outletIds: string[] = u.outlet_ids;
  if (u.role === "owner") {
    const all = await tx.query<{ id: string }>("select id from outlets where tenant_id = $1", [u.tenant_id]);
    outletIds = all.rows.map((r) => r.id);
  }
  const role = u.role as Role;
  let permissions = (u.perm_override ?? ROLE_DEFAULT_PERMISSIONS[role]) as Permission[];
  const entitlements = u.tenant_id ? await loadEntitlements(tx, u.tenant_id) : null;
  if (entitlements) {
    // A feature switched off in the plan removes the permissions that use it, for every role.
    permissions = permissions.filter((p) => !(PERMISSION_FEATURE[p] && !entitlements.features[PERMISSION_FEATURE[p]!]));
  }
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role,
    tenantId: u.tenant_id,
    tenantName: u.tenant_name,
    tenantSlug: u.tenant_slug,
    staffCode: u.staff_code,
    outletIds,
    permissions,
    entitlements,
    branding: u.tenant_slug ? await loadBranding(tx, u.tenant_slug) : null,
  };
}

const PERMISSION_FEATURE: Partial<Record<Permission, FeatureKey>> = {
  "reports.view": "reports",
  "kds.view": "kitchen_display",
  "cash.manage": "day_close",
  "day.close": "day_close",
  "day.reopen": "day_close",
  "feedback.manage": "feedback",
  "staff.manage": "staff",
  "staff.clock": "staff",
};

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw unauthorized();
  const claims = verifyToken(header.slice(7));
  const db: DbContext = { tenantId: claims.tid, isSuperAdmin: claims.role === "super_admin" };

  const { user, deviceOk } = await withContext(db, async (tx) => ({
    user: await loadSessionUser(tx, claims.sub),
    // Sessions started on a desktop app end as soon as the owner revokes that computer.
    deviceOk: !claims.did || !!(await tx.query("select 1 from desktop_devices where id = $1 and revoked_at is null", [claims.did])).rows[0],
  }));
  if (!user || user.role !== claims.role || user.tenantId !== claims.tid) {
    throw unauthorized("Your account is no longer active");
  }
  if (!deviceOk) throw unauthorized("This computer has been removed from Restro OS");
  const sessionOutletId = claims.oid ?? null;
  // A PIN session only ever sees the outlet the device signed in to.
  const outletIds = sessionOutletId ? user.outletIds.filter((id) => id === sessionOutletId) : user.outletIds;
  req.auth = { ...user, outletIds, sessionOutletId, db };
  next();
}

export function requirePermission(...perms: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const auth = req.auth;
    if (!auth) throw unauthorized();
    if (!perms.every((p) => auth.permissions.includes(p))) throw forbidden();
    next();
  };
}

export function requireSuperAdmin(req: Request, _res: Response, next: NextFunction) {
  if (req.auth?.role !== "super_admin") throw forbidden();
  next();
}

export function requireTenantUser(req: Request, _res: Response, next: NextFunction) {
  if (!req.auth?.tenantId) throw forbidden("This action is for restaurant accounts");
  next();
}

/** Outlets the caller may act on; owners get every outlet in their tenant. */
export function canAccessOutlet(auth: AuthContext, outletId: string): boolean {
  return auth.outletIds.includes(outletId);
}

export function assertOutlet(auth: AuthContext, outletId: string) {
  if (!canAccessOutlet(auth, outletId)) throw forbidden("You do not work at this outlet");
}

export function can(auth: AuthContext, perm: Permission) {
  return auth.permissions.includes(perm);
}
