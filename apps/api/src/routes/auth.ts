import { randomUUID, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { withContext, withoutContext } from "../db.ts";
import { loadSessionUser, requireAuth } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { PlanError, loadEntitlements } from "../lib/entitlements.ts";
import { deviceFromToken } from "../lib/devices.ts";
import { unauthorized } from "../lib/http.ts";
import { pinLookup, signToken, verifyPassword } from "../lib/security.ts";
import { PIN_ROLES_BY_DEVICE, type Role } from "@ros/shared";

export const authRouter = Router();

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false });

// Compared when the email is unknown, so response time does not reveal which accounts exist.
const DUMMY_HASH = bcrypt.hashSync(randomUUID(), 12);

const credentials = {
  email: z.string().trim().email().max(200),
  password: z.string().min(1).max(200),
};
const loginSchema = z.object({ ...credentials, tenantSlug: z.string().trim().toLowerCase().min(2).max(41) });
const platformLoginSchema = z.object(credentials);

type AuthRow = {
  id: string; tenant_id: string | null; role: Role; password_hash: string | null;
  is_active: boolean; tenant_status: string | null; tenant_slug: string | null;
};

/**
 * Password sign-in. Restaurant users sign in on their restaurant's page (tenantSlug), and the platform
 * Super Admin only through the separate platform endpoint. Any mismatch looks exactly like a wrong password.
 */
async function checkPassword(email: string, password: string, scope: { tenantSlug: string } | "platform"): Promise<AuthRow> {
  const row = await withoutContext(async (tx) => {
    const { rows } = await tx.query("select * from auth_user_by_email($1)", [email]);
    return rows[0] as AuthRow | undefined;
  });
  const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
  const inScope = row && (scope === "platform" ? row.role === "super_admin" : row.role !== "super_admin" && row.tenant_slug === scope.tenantSlug);
  if (!row || !row.password_hash || !ok || !row.is_active || !inScope) throw unauthorized("Wrong email or password");
  if (row.tenant_id && row.tenant_status !== "active") throw unauthorized("This restaurant account is suspended. Contact support.");
  return row;
}

authRouter.post("/platform/login", limiter, async (req, res) => {
  const { email, password } = platformLoginSchema.parse(req.body);
  await finishLogin(req, res, await checkPassword(email, password, "platform"));
});

const deviceToken = z.string().min(20).max(200).optional();

authRouter.post("/login", limiter, async (req, res) => {
  const { email, password, tenantSlug, deviceToken: dt } = loginSchema.extend({ deviceToken }).parse(req.body);
  // The desktop app is an outlet counter: it signs in with the counter PIN only, never email.
  if (dt) throw unauthorized("On the counter computer, sign in with the outlet's counter PIN");
  await finishLogin(req, res, await checkPassword(email, password, { tenantSlug }));
});

async function finishLogin(req: Request, res: Response, row: AuthRow) {
  const db = { tenantId: row.tenant_id, isSuperAdmin: row.role === "super_admin" };
  const user = await withContext(db, async (tx) => {
    const u = await loadSessionUser(tx, row.id);
    await tx.query("select auth_touch_login($1)", [row.id]);
    req.auth = u ? { ...u, sessionOutletId: null, db } : undefined;
    await audit(tx, req, { action: "auth.login", entity: "user", entityId: row.id });
    return u;
  });
  if (!user) throw unauthorized("Wrong email or password");

  const token = signToken({ sub: user.id, tid: user.tenantId, role: user.role, kind: "password" });
  res.json({ token, user });
}

const pinField = z.string().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits");
const pinSchema = z.discriminatedUnion("device", [
  // Waiter app: Waiter ID (e.g. 881001 = restaurant 88, outlet 1, waiter 001) + PIN. Nothing else needed.
  z.object({ device: z.literal("mobile"), staffCode: z.string().trim().regex(/^\d{4,12}$/, "Enter your Waiter ID"), pin: pinField }),
  // Desktop app: the outlet's counter PIN on a registered computer (the computer knows its outlet).
  z.object({ device: z.literal("desktop"), tenantSlug: z.string().trim().toLowerCase().min(2).max(41), pin: pinField, deviceToken: z.string().min(20).max(200).optional(), outletCode: z.string().optional() }),
]);

// Slows down guessing a 4-digit PIN for one Waiter ID: 8 wrong tries locks it for 15 minutes.
const pinFailures = new Map<string, { count: number; until: number }>();
const LOCK_AFTER = 8;
const LOCK_MS = 15 * 60 * 1000;
function checkLock(key: string) {
  const f = pinFailures.get(key);
  if (f && f.count >= LOCK_AFTER && f.until > Date.now()) throw unauthorized("Too many wrong PINs. Try again in 15 minutes or ask your manager.");
}
function recordFailure(key: string) {
  const f = pinFailures.get(key);
  const fresh = !f || f.until < Date.now();
  pinFailures.set(key, { count: fresh ? 1 : f!.count + 1, until: Date.now() + LOCK_MS });
}

type PinMatch = { userId: string; tenantId: string; outletId: string; role: Role; deviceId: string | null } | { blocked: true; kitchen?: boolean } | null;

authRouter.post("/pin-login", limiter, async (req, res) => {
  const input = pinSchema.parse(req.body);
  const { pin, device } = input;
  const lockKey = input.device === "mobile" ? `staff:${input.staffCode}` : `device:${input.deviceToken ?? req.ip}`;
  checkLock(lockKey);

  const found: PinMatch = await withoutContext(async (tx) => {
    if (input.device === "mobile") {
      const u = (await tx.query("select * from auth_user_by_staff_code($1)", [input.staffCode])).rows[0];
      if (!u || !u.is_active || u.tenant_status !== "active" || !u.outlet_active || !u.pin_lookup) return null;
      const given = Buffer.from(pinLookup(u.tenant_id, pin));
      const stored = Buffer.from(u.pin_lookup);
      if (given.length !== stored.length || !timingSafeEqual(given, stored)) return null;
      if (!PIN_ROLES_BY_DEVICE.mobile.includes(u.role)) return null;
      const ent = await loadEntitlements(tx, u.tenant_id);
      if (!ent?.features.waiter_app) return { blocked: true };
      return { userId: u.id, tenantId: u.tenant_id, outletId: u.outlet_id, role: u.role as Role, deviceId: null };
    }
    // Desktop PINs only work on a registered computer, and only its own outlet's counter PIN or kitchen PIN.
    if (!input.deviceToken) throw unauthorized("Set up this computer with the setup code from the owner's dashboard");
    const d = await deviceFromToken(tx, input.deviceToken);
    if (d.tenantSlug !== input.tenantSlug) return null;
    const outlet = (await tx.query("select * from auth_outlet_by_code($1, $2)", [d.tenantSlug, d.outletCode])).rows[0];
    if (!outlet || !outlet.outlet_active || outlet.tenant_status !== "active") return null;
    const user = (await tx.query(
      "select * from auth_user_by_pin($1, $2) where counter_outlet_id = $1 or kitchen_outlet_id = $1",
      [outlet.outlet_id, pinLookup(outlet.tenant_id, pin)],
    )).rows[0];
    if (!user || !user.is_active || !PIN_ROLES_BY_DEVICE.desktop.includes(user.role)) return null;
    const ent = await loadEntitlements(tx, outlet.tenant_id);
    if (!ent?.features.desktop_app) return { blocked: true };
    // The kitchen PIN works only while the outlet has a kitchen screen (owner's switch, allowed by the plan).
    if (user.kitchen_outlet_id === outlet.outlet_id && !(user.kitchen_screen && ent.features.kitchen_display)) return { blocked: true, kitchen: true };
    return { userId: user.id, tenantId: outlet.tenant_id, outletId: outlet.outlet_id, role: user.role as Role, deviceId: d.deviceId };
  });
  if (!found) {
    recordFailure(lockKey);
    throw unauthorized(device === "mobile" ? "Wrong Waiter ID or PIN" : "Wrong PIN");
  }
  pinFailures.delete(lockKey);
  if ("blocked" in found) {
    if (found.kitchen) throw new PlanError("This outlet's kitchen screen is switched off. Ask the owner to turn it on in the dashboard.");
    throw new PlanError(device === "mobile" ? "The waiter app is not included in this restaurant's plan." : "The desktop app is not included in this restaurant's plan.");
  }

  const db = { tenantId: found.tenantId, isSuperAdmin: false };
  const user = await withContext(db, async (tx) => {
    const u = await loadSessionUser(tx, found.userId);
    await tx.query("select auth_touch_login($1)", [found.userId]);
    req.auth = u ? { ...u, sessionOutletId: found.outletId, db } : undefined;
    await audit(tx, req, { action: "auth.pin_login", entity: "user", entityId: found.userId, outletId: found.outletId, meta: { device, deviceId: found.deviceId } });
    return u;
  });
  if (!user) throw unauthorized(device === "mobile" ? "Wrong Waiter ID or PIN" : "Wrong PIN");

  const token = signToken({ sub: user.id, tid: user.tenantId, role: user.role, oid: found.outletId, kind: "pin", ...(found.deviceId ? { did: found.deviceId } : {}) });
  res.json({ token, user: { ...user, outletIds: [found.outletId] }, outletId: found.outletId });
});

authRouter.get("/me", requireAuth, (req, res) => {
  const { db: _db, ...user } = req.auth!;
  res.json({ user });
});
