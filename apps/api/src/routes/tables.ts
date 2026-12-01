import { Router } from "express";
import { z } from "zod";
import { withContext } from "../db.ts";
import { assertOutlet, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { checkLimit } from "../lib/entitlements.ts";
import { notFound } from "../lib/http.ts";
import { publish } from "../realtime.ts";

export const tablesRouter = Router();
tablesRouter.use(requireAuth, requireTenantUser);

tablesRouter.get("/", requirePermission("outlets.view"), async (req, res) => {
  const outletId = z.string().uuid().parse(req.query.outletId);
  assertOutlet(req.auth!, outletId);
  const tables = await withContext(req.auth!.db, async (tx) =>
    (await tx.query("select * from dining_tables where outlet_id = $1 order by area, sort_order, name", [outletId])).rows,
  );
  res.json({ tables });
});

const tableSchema = z.object({
  outletId: z.string().uuid(),
  name: z.string().trim().min(1).max(20),
  area: z.string().trim().min(1).max(40).default("Main"),
  seats: z.number().int().min(1).max(50).default(4),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

tablesRouter.post("/", requirePermission("tables.manage"), async (req, res) => {
  const input = tableSchema.parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const table = await withContext(auth.db, async (tx) => {
    await checkLimit(tx, auth.entitlements, "max_tables", input.outletId, "select count(*) as n from dining_tables where outlet_id = $1", [input.outletId]);
    const row = (await tx.query(
      `insert into dining_tables (tenant_id, outlet_id, name, area, seats, sort_order) values ($1,$2,$3,$4,$5,$6) returning *`,
      [auth.tenantId, input.outletId, input.name, input.area, input.seats, input.sortOrder ?? 0],
    )).rows[0];
    await audit(tx, req, { action: "table.create", entity: "table", entityId: row.id, outletId: input.outletId });
    return row;
  });
  publish({ kind: "table", outletId: input.outletId });
  res.status(201).json({ table });
});

/** Creates tables T1..Tn in one go for quick setup. */
tablesRouter.post("/bulk", requirePermission("tables.manage"), async (req, res) => {
  const input = z.object({
    outletId: z.string().uuid(),
    prefix: z.string().trim().min(1).max(5).default("T"),
    from: z.number().int().min(1).max(500),
    to: z.number().int().min(1).max(500),
    area: z.string().trim().min(1).max(40).default("Main"),
    seats: z.number().int().min(1).max(50).default(4),
  }).refine((v) => v.to >= v.from && v.to - v.from < 100, "Up to 100 tables at a time").parse(req.body);
  const auth = req.auth!;
  assertOutlet(auth, input.outletId);
  const count = await withContext(auth.db, async (tx) => {
    // Only names that don't exist yet are new tables.
    const adding = Number((await tx.query(
      `select count(*) as n from generate_series($3::int, $4::int) n
        where not exists (select 1 from dining_tables where outlet_id = $1 and name = $2 || n)`,
      [input.outletId, input.prefix, input.from, input.to],
    )).rows[0].n);
    await checkLimit(tx, auth.entitlements, "max_tables", input.outletId, "select count(*) as n from dining_tables where outlet_id = $1", [input.outletId], adding);
    const { rowCount } = await tx.query(
      `insert into dining_tables (tenant_id, outlet_id, name, area, seats, sort_order)
       select $1, $2, $3 || n, $4, $5, n from generate_series($6::int, $7::int) n
       on conflict (outlet_id, name) do nothing`,
      [auth.tenantId, input.outletId, input.prefix, input.area, input.seats, input.from, input.to],
    );
    await audit(tx, req, { action: "table.bulk_create", entity: "table", outletId: input.outletId, meta: input });
    return rowCount;
  });
  publish({ kind: "table", outletId: input.outletId });
  res.status(201).json({ created: count });
});

tablesRouter.patch("/:id", requirePermission("tables.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = tableSchema.omit({ outletId: true }).partial().extend({
    isActive: z.boolean().optional(),
    regenerateQr: z.boolean().optional(),
  }).parse(req.body);
  const auth = req.auth!;
  const table = await withContext(auth.db, async (tx) => {
    const row = (await tx.query(
      `update dining_tables set name = coalesce($2, name), area = coalesce($3, area), seats = coalesce($4, seats),
              sort_order = coalesce($5, sort_order), is_active = coalesce($6, is_active),
              qr_token = case when $7 then encode(gen_random_bytes(12), 'hex') else qr_token end
        where id = $1 and outlet_id = any($8::uuid[]) returning *`,
      [id, input.name ?? null, input.area ?? null, input.seats ?? null, input.sortOrder ?? null, input.isActive ?? null,
        !!input.regenerateQr, auth.outletIds],
    )).rows[0];
    if (row) await audit(tx, req, { action: "table.update", entity: "table", entityId: id, outletId: row.outlet_id, meta: input });
    return row;
  });
  if (!table) throw notFound("Table not found");
  publish({ kind: "table", outletId: table.outlet_id });
  res.json({ table });
});
