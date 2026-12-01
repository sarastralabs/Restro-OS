import { Router } from "express";
import { z } from "zod";
import { withContext } from "../db.ts";
import { assertOutlet, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { pinLookup } from "../lib/security.ts";
import { audit } from "../lib/audit.ts";
import { checkLimit } from "../lib/entitlements.ts";
import { notFound } from "../lib/http.ts";
import { counterCode, nextOutletNo } from "../lib/ids.ts";

export const outletsRouter = Router();
outletsRouter.use(requireAuth, requireTenantUser);

outletsRouter.get("/", async (req, res) => {
  const auth = req.auth!;
  const outlets = await withContext(auth.db, async (tx) => {
    const { rows } = await tx.query(
      `select id, name, code, address, city, phone, gstin, timezone, currency, is_active, created_at,
              service_charge_pct, qr_order_mode, outlet_no,
              (select u.staff_code from users u where u.counter_outlet_id = outlets.id) as counter_code,
              exists (select 1 from users u where u.counter_outlet_id = outlets.id and u.is_active) as has_counter_pin
         from outlets where id = any($1::uuid[]) order by name`,
      [auth.outletIds],
    );
    return rows;
  });
  res.json({ outlets });
});

const outletSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, "Use letters, numbers and dashes"),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(20).optional(),
  gstin: z.string().trim().max(15).optional(),
});

outletsRouter.post("/", requirePermission("outlets.manage"), async (req, res) => {
  const input = outletSchema.parse(req.body);
  const auth = req.auth!;
  const outlet = await withContext(auth.db, async (tx) => {
    await checkLimit(tx, auth.entitlements, "max_outlets", auth.tenantId!, "select count(*) as n from outlets", []);
    const { rows } = await tx.query(
      `insert into outlets (tenant_id, name, code, address, city, phone, gstin, outlet_no)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning *`,
      [auth.tenantId, input.name, input.code, input.address ?? null, input.city ?? null, input.phone ?? null, input.gstin ?? null, await nextOutletNo(tx, auth.tenantId!)],
    );
    await audit(tx, req, { action: "outlet.create", entity: "outlet", entityId: rows[0].id, outletId: rows[0].id });
    return rows[0];
  });
  res.status(201).json({ outlet });
});

outletsRouter.patch("/:id", requirePermission("outlets.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = outletSchema.partial().extend({
    isActive: z.boolean().optional(),
    serviceChargePct: z.number().min(0).max(20).optional(),
    qrOrderMode: z.enum(["auto", "approve"]).optional(),
  }).parse(req.body);
  const auth = req.auth!;
  const outlet = await withContext(auth.db, async (tx) => {
    const { rows } = await tx.query(
      `update outlets set
          name = coalesce($2, name), code = coalesce($3, code), address = coalesce($4, address),
          city = coalesce($5, city), phone = coalesce($6, phone), gstin = coalesce($7, gstin),
          is_active = coalesce($8, is_active), service_charge_pct = coalesce($9, service_charge_pct),
          qr_order_mode = coalesce($10, qr_order_mode)
        where id = $1 returning *`,
      [id, input.name ?? null, input.code ?? null, input.address ?? null, input.city ?? null, input.phone ?? null, input.gstin ?? null,
        input.isActive ?? null, input.serviceChargePct ?? null, input.qrOrderMode ?? null],
    );
    if (rows[0]) await audit(tx, req, { action: "outlet.update", entity: "outlet", entityId: id, outletId: id, meta: input });
    return rows[0];
  });
  if (!outlet) throw notFound("Outlet not found");
  res.json({ outlet });
});

/**
 * The outlet's counter PIN: the only way to sign in to the desktop app at this outlet.
 * Stored on a cashier-role "counter" account tied to the outlet (one per outlet), never in plain text.
 */
outletsRouter.put("/:id/counter-pin", requirePermission("outlets.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { pin } = z.object({ pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits") }).parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, id);
  await withContext(auth.db, async (tx) => {
    const outlet = (await tx.query("select id, name from outlets where id = $1", [id])).rows[0];
    if (!outlet) throw notFound("Outlet not found");
    const lookup = pinLookup(auth.tenantId!, pin);
    const existing = (await tx.query("select id from users where counter_outlet_id = $1", [id])).rows[0];
    if (existing) {
      await tx.query("update users set pin_lookup = $2, is_active = true where id = $1", [existing.id, lookup]);
    } else {
      const u = (await tx.query(
        `insert into users (tenant_id, name, pin_lookup, role, counter_outlet_id, staff_code) values ($1, $2, $3, 'cashier', $4, $5) returning id`,
        [auth.tenantId, `${outlet.name} Counter`, lookup, id, await counterCode(tx, id)],
      )).rows[0];
      await tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3)", [auth.tenantId, u.id, id]);
    }
    await audit(tx, req, { action: "outlet.counter_pin", entity: "outlet", entityId: id, outletId: id });
  });
  res.json({ ok: true });
});
