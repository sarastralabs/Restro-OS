// Desktop app computers registered to outlets: activation (from the app), list and revoke (owner/manager).
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { withContext, withoutContext } from "../db.ts";
import { requireAuth, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { newDeviceToken, normalizeSetupCode, sha256 } from "../lib/devices.ts";
import { forbidden, notFound, unauthorized } from "../lib/http.ts";

export const devicesRouter = Router();

/** Called by the desktop app on first launch with the setup code from its installer name (or typed in). */
devicesRouter.post(
  "/activate",
  rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false }),
  async (req, res) => {
    const { code, label } = z.object({ code: z.string().max(20), label: z.string().trim().max(60).optional() }).parse(req.body);
    const normalized = normalizeSetupCode(code);
    if (!normalized) throw unauthorized("That setup code is not valid");
    const token = newDeviceToken();
    const row = await withoutContext(async (tx) =>
      (await tx.query("select * from desktop_device_activate($1, $2, $3)", [sha256(normalized), sha256(token), label ?? null])).rows[0],
    );
    if (!row) throw unauthorized("That setup code is not valid or has already been used. Get a new one from the owner's dashboard.");
    res.json({
      deviceToken: token,
      restaurant: { slug: row.tenant_slug, name: row.tenant_name },
      outlet: { code: row.outlet_code, name: row.outlet_name },
    });
  },
);

devicesRouter.get("/", requireAuth, requireTenantUser, async (req, res) => {
  const auth = req.auth!;
  if (auth.role !== "owner" && auth.role !== "manager") throw forbidden();
  const devices = await withContext(auth.db, async (tx) =>
    (await tx.query(
      `select d.id, d.label, d.activated_at, d.last_seen_at, d.revoked_at, d.created_at, d.setup_expires_at,
              o.name as outlet_name, o.code as outlet_code, u.name as created_by_name,
              case when d.revoked_at is not null then 'revoked'
                   when d.activated_at is not null then 'active'
                   when d.setup_expires_at < now() then 'expired'
                   else 'waiting' end as status
         from desktop_devices d join outlets o on o.id = d.outlet_id left join users u on u.id = d.created_by
        where d.outlet_id = any($1::uuid[])
        order by d.created_at desc limit 100`,
      [auth.outletIds],
    )).rows,
  );
  res.json({ devices });
});

devicesRouter.delete("/:id", requireAuth, requireTenantUser, async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  if (auth.role !== "owner" && auth.role !== "manager") throw forbidden();
  const row = await withContext(auth.db, async (tx) => {
    const r = (await tx.query(
      `update desktop_devices set revoked_at = now(), setup_code_hash = null
        where id = $1 and outlet_id = any($2::uuid[]) and revoked_at is null returning id, outlet_id`,
      [id, auth.outletIds],
    )).rows[0];
    if (r) await audit(tx, req, { action: "device.revoke", entity: "desktop_device", entityId: id, outletId: r.outlet_id });
    return r;
  });
  if (!row) throw notFound("Computer not found");
  res.json({ ok: true });
});

/** The desktop app refreshes what it shows (restaurant, outlet, counter ID) at every start. */
devicesRouter.post(
  "/whoami",
  rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false }),
  async (req, res) => {
    const { deviceToken } = z.object({ deviceToken: z.string().min(20).max(200) }).parse(req.body);
    const row = await withoutContext(async (tx) => (await tx.query("select * from desktop_device_info($1)", [sha256(deviceToken)])).rows[0]);
    if (!row) throw unauthorized("This computer is not set up for Restro OS any more. Ask the owner for a new setup code.");
    res.json({
      restaurant: { slug: row.tenant_slug, name: row.tenant_name },
      outlet: { code: row.outlet_code, name: row.outlet_name, counterCode: row.counter_code },
    });
  },
);
