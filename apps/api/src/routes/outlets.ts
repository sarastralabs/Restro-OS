import { Router } from "express";
import { z } from "zod";
import { withContext } from "../db.ts";
import { assertOutlet, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { pinLookup } from "../lib/security.ts";
import { audit } from "../lib/audit.ts";
import { PlanError, checkLimit } from "../lib/entitlements.ts";
import { badRequest, notFound } from "../lib/http.ts";
import { publish } from "../realtime.ts";
import type { Tx } from "../db.ts";
import { counterCode, nextOutletNo } from "../lib/ids.ts";

export const outletsRouter = Router();
outletsRouter.use(requireAuth, requireTenantUser);

outletsRouter.get("/", async (req, res) => {
  const auth = req.auth!;
  const outlets = await withContext(auth.db, async (tx) => {
    const { rows } = await tx.query(
      `select id, name, code, address, city, phone, gstin, timezone, currency, is_active, created_at,
              service_charge_pct, kitchen_screen, outlet_no,
              (select u.staff_code from users u where u.counter_outlet_id = outlets.id) as counter_code,
              exists (select 1 from users u where u.counter_outlet_id = outlets.id and u.is_active) as has_counter_pin,
              exists (select 1 from users u where u.kitchen_outlet_id = outlets.id and u.is_active) as has_kitchen_pin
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
    kitchenScreen: z.boolean().optional(),
  }).parse(req.body);
  const auth = req.auth!;
  if (input.kitchenScreen && !auth.entitlements?.features.kitchen_display) {
    throw new PlanError("The kitchen screen is not included in this restaurant's plan.");
  }
  const outlet = await withContext(auth.db, async (tx) => {
    const { rows } = await tx.query(
      `update outlets set
          name = coalesce($2, name), code = coalesce($3, code), address = coalesce($4, address),
          city = coalesce($5, city), phone = coalesce($6, phone), gstin = coalesce($7, gstin),
          is_active = coalesce($8, is_active), service_charge_pct = coalesce($9, service_charge_pct),
          kitchen_screen = coalesce($10, kitchen_screen)
        where id = $1 returning *`,
      [id, input.name ?? null, input.code ?? null, input.address ?? null, input.city ?? null, input.phone ?? null, input.gstin ?? null,
        input.isActive ?? null, input.serviceChargePct ?? null, input.kitchenScreen ?? null],
    );
    if (rows[0]) await audit(tx, req, { action: "outlet.update", entity: "outlet", entityId: id, outletId: id, meta: input });
    return rows[0];
  });
  if (!outlet) throw notFound("Outlet not found");
  // Counter, waiter app and guest page switch between the two status flows live.
  if (input.kitchenScreen !== undefined) publish({ kind: "menu", outletId: id });
  res.json({ outlet });
});

/**
 * Saves the outlet's counter or kitchen PIN. Each is an account tied to the outlet (one of each per outlet), not a
 * person: the counter is a cashier, the kitchen a kitchen-role account. The two PINs must differ, since the
 * desktop app tells them apart by the PIN alone.
 */
async function saveOutletPin(tx: Tx, tenantId: string, outletId: string, kind: "counter" | "kitchen", pin: string) {
  const outlet = (await tx.query("select id, name from outlets where id = $1", [outletId])).rows[0];
  if (!outlet) throw notFound("Outlet not found");
  const lookup = pinLookup(tenantId, pin);
  const col = kind === "counter" ? "counter_outlet_id" : "kitchen_outlet_id";
  const other = kind === "counter" ? "kitchen_outlet_id" : "counter_outlet_id";
  const clash = (await tx.query(`select 1 from users where ${other} = $1 and pin_lookup = $2`, [outletId, lookup])).rows[0];
  if (clash) throw badRequest(kind === "counter" ? "Use a different PIN from the kitchen PIN" : "Use a different PIN from the counter PIN");
  const existing = (await tx.query(`select id from users where ${col} = $1`, [outletId])).rows[0];
  if (existing) {
    await tx.query("update users set pin_lookup = $2, is_active = true where id = $1", [existing.id, lookup]);
    return;
  }
  const u = (await tx.query(
    `insert into users (tenant_id, name, pin_lookup, role, ${col}, staff_code) values ($1, $2, $3, $4, $5, $6) returning id`,
    [tenantId, `${outlet.name} ${kind === "counter" ? "Counter" : "Kitchen"}`, lookup, kind === "counter" ? "cashier" : "kitchen", outletId,
      kind === "counter" ? await counterCode(tx, outletId) : null],
  )).rows[0];
  await tx.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3)", [tenantId, u.id, outletId]);
}

const pinBody = z.object({ pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits") });

/** The outlet's counter PIN: signs in the desktop app at this outlet to the Counter. */
outletsRouter.put("/:id/counter-pin", requirePermission("outlets.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { pin } = pinBody.parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, id);
  await withContext(auth.db, async (tx) => {
    await saveOutletPin(tx, auth.tenantId!, id, "counter", pin);
    await audit(tx, req, { action: "outlet.counter_pin", entity: "outlet", entityId: id, outletId: id });
  });
  res.json({ ok: true });
});

/** The outlet's kitchen PIN: signs in the desktop app at this outlet to the Kitchen screen (when the outlet has one). */
outletsRouter.put("/:id/kitchen-pin", requirePermission("outlets.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { pin } = pinBody.parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, id);
  if (!auth.entitlements?.features.kitchen_display) throw new PlanError("The kitchen screen is not included in this restaurant's plan.");
  await withContext(auth.db, async (tx) => {
    await saveOutletPin(tx, auth.tenantId!, id, "kitchen", pin);
    await audit(tx, req, { action: "outlet.kitchen_pin", entity: "outlet", entityId: id, outletId: id });
  });
  res.json({ ok: true });
});
