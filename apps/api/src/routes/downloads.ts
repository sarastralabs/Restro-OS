// Desktop app installer, one download per outlet. Choosing an outlet creates a pending device with a one-time
// setup code; the code rides in the installer's file name, the installer records the name, and the app activates
// itself for that outlet on first launch. A short-lived signed link lets a plain <a href> download work.
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { withContext } from "../db.ts";
import { env } from "../env.ts";
import { assertOutlet, requireAuth, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { newSetupCode, sha256 } from "../lib/devices.ts";
import { requireFeature } from "../lib/entitlements.ts";
import { forbidden, notFound } from "../lib/http.ts";

export const downloadsRouter = Router();

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIR = path.resolve(here, "../../../desktop/dist");

/** The newest Windows installer: DESKTOP_INSTALLER_PATH, else the latest .exe that electron-builder produced. */
function findInstaller(): { file: string; size: number; builtAt: Date } | null {
  const explicit = process.env.DESKTOP_INSTALLER_PATH;
  const candidates = explicit
    ? [explicit]
    : existsSync(DEFAULT_DIR)
      ? readdirSync(DEFAULT_DIR).filter((f) => /setup.*\.exe$/i.test(f) && !/uninstaller/i.test(f)).map((f) => path.join(DEFAULT_DIR, f))
      : [];
  const files = candidates.filter((f) => existsSync(f)).map((f) => ({ file: f, ...statSync(f) }));
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const f = files[0];
  return f ? { file: f.file, size: f.size, builtAt: f.mtime } : null;
}

const PURPOSE = "desktop-download";
const guard = [requireAuth, requireTenantUser, requireFeature("desktop_app")] as const;

/** Installer info for the Apps tab. */
downloadsRouter.get("/desktop", ...guard, (req, res) => {
  const auth = req.auth!;
  if (auth.role !== "owner" && auth.role !== "manager") throw forbidden("Only owners and managers can download the desktop app");
  const installer = findInstaller();
  res.json(installer ? { available: true, size: installer.size, builtAt: installer.builtAt } : { available: false });
});

/** Prepares a download for one outlet: registers a pending computer and returns a 10-minute link. */
downloadsRouter.post("/desktop", ...guard, async (req, res) => {
  const auth = req.auth!;
  if (auth.role !== "owner" && auth.role !== "manager") throw forbidden("Only owners and managers can download the desktop app");
  const { outletId, label } = z.object({ outletId: z.string().uuid(), label: z.string().trim().max(60).optional() }).parse(req.body);
  assertOutlet(auth, outletId);
  if (!findInstaller()) throw notFound("The installer has not been published yet");

  const code = newSetupCode();
  const outlet = await withContext(auth.db, async (tx) => {
    const o = (await tx.query("select id, name, code from outlets where id = $1 and is_active", [outletId])).rows[0];
    if (!o) throw notFound("Outlet not found or closed");
    const d = (await tx.query(
      `insert into desktop_devices (tenant_id, outlet_id, label, setup_code_hash, setup_expires_at, created_by)
       values ($1, $2, $3, $4, now() + interval '7 days', $5) returning id`,
      [auth.tenantId, outletId, label ?? null, sha256(code), auth.id],
    )).rows[0];
    await audit(tx, req, { action: "device.download", entity: "desktop_device", entityId: d.id, outletId });
    return o;
  });

  // The installer copies its own file name into the app; the app reads the code between the brackets.
  const fileName = `Restro OS Setup - ${outlet.code} [${code}].exe`;
  const token = jwt.sign({ purpose: PURPOSE, fileName }, env.jwtSecret, { expiresIn: "10m", issuer: "restaurant-os" });
  res.status(201).json({ url: `/downloads/desktop/${token}`, fileName, setupCode: code, outlet: { name: outlet.name, code: outlet.code }, expiresInDays: 7 });
});

downloadsRouter.get("/desktop/:token", (req, res) => {
  let claims: { purpose?: string; fileName?: string };
  try {
    claims = jwt.verify(z.string().max(1000).parse(req.params.token), env.jwtSecret, { issuer: "restaurant-os", algorithms: ["HS256"] }) as typeof claims;
  } catch {
    throw notFound("This download link has expired. Get a new one from your dashboard.");
  }
  if (claims.purpose !== PURPOSE || !claims.fileName) throw notFound("Download not found");
  const installer = findInstaller();
  if (!installer) throw notFound("The installer has not been published yet");
  const safeName = claims.fileName.replace(/[^A-Za-z0-9 ._\-[\]]/g, "");
  res.setHeader("content-type", "application/vnd.microsoft.portable-executable");
  res.setHeader("content-length", String(installer.size));
  res.setHeader("content-disposition", `attachment; filename="${safeName}"`);
  createReadStream(installer.file).pipe(res);
});
