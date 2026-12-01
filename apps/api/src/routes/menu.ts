import { Router } from "express";
import { z } from "zod";
import { withContext, type Tx } from "../db.ts";
import { assertOutlet, can, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { forbidden, notFound } from "../lib/http.ts";
import { publish } from "../realtime.ts";

export const menuRouter = Router();
menuRouter.use(requireAuth, requireTenantUser);

/** Full menu tree. With an outlet, availability and price overrides for that outlet are applied. */
export async function loadMenu(tx: Tx, outletId: string | null, opts: { activeOnly: boolean }) {
  const categories = (await tx.query(
    `select id, name, sort_order, is_active from menu_categories ${opts.activeOnly ? "where is_active" : ""} order by sort_order, name`,
  )).rows;
  const items = (await tx.query(
    `select mi.id, mi.category_id, mi.name, mi.description, mi.price as base_price,
            coalesce(oi.price_override, mi.price) as price, mi.tax_rate, mi.food_type, mi.station, mi.image_url,
            mi.is_active, mi.sort_order, coalesce(oi.is_available, true) as is_available
       from menu_items mi
       left join outlet_items oi on oi.item_id = mi.id and oi.outlet_id = $1
      ${opts.activeOnly ? "where mi.is_active" : ""}
      order by mi.sort_order, mi.name`,
    [outletId],
  )).rows;
  const variants = (await tx.query("select id, item_id, name, price from menu_item_variants order by sort_order, price")).rows;
  const addons = (await tx.query("select id, item_id, name, price from menu_item_addons order by name")).rows;
  return categories.map((c) => ({
    ...c,
    items: items
      .filter((i) => i.category_id === c.id)
      .map((i) => ({
        ...i,
        variants: variants.filter((v) => v.item_id === i.id),
        addons: addons.filter((a) => a.item_id === i.id),
      })),
  }));
}

menuRouter.get("/", requirePermission("menu.view"), async (req, res) => {
  const auth = req.auth!;
  const outletId = req.query.outletId ? z.string().uuid().parse(req.query.outletId) : null;
  if (outletId) assertOutlet(auth, outletId);
  const categories = await withContext(auth.db, (tx) => loadMenu(tx, outletId, { activeOnly: !can(auth, "menu.manage") }));
  res.json({ categories });
});

const categorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
});

menuRouter.post("/categories", requirePermission("menu.manage"), async (req, res) => {
  const input = categorySchema.parse(req.body);
  const auth = req.auth!;
  const category = await withContext(auth.db, async (tx) => {
    const row = (await tx.query(
      "insert into menu_categories (tenant_id, name, sort_order) values ($1, $2, $3) returning *",
      [auth.tenantId, input.name, input.sortOrder ?? 0],
    )).rows[0];
    await audit(tx, req, { action: "menu.category_create", entity: "menu_category", entityId: row.id });
    return row;
  });
  res.status(201).json({ category });
});

menuRouter.patch("/categories/:id", requirePermission("menu.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = categorySchema.partial().parse(req.body);
  const auth = req.auth!;
  const category = await withContext(auth.db, async (tx) => {
    const row = (await tx.query(
      `update menu_categories set name = coalesce($2, name), sort_order = coalesce($3, sort_order), is_active = coalesce($4, is_active)
        where id = $1 returning *`,
      [id, input.name ?? null, input.sortOrder ?? null, input.isActive ?? null],
    )).rows[0];
    if (row) await audit(tx, req, { action: "menu.category_update", entity: "menu_category", entityId: id, meta: input });
    return row;
  });
  if (!category) throw notFound("Category not found");
  res.json({ category });
});

const money = z.number().min(0).max(1_000_000);
const itemSchema = z.object({
  categoryId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional().nullable(),
  price: money,
  taxRate: z.union([z.literal(0), z.literal(5), z.literal(12), z.literal(18), z.literal(28)]).default(5),
  foodType: z.enum(["veg", "non_veg", "egg"]).default("veg"),
  station: z.string().trim().toLowerCase().regex(/^[a-z][a-z_]{1,20}$/).default("kitchen"),
  imageUrl: z.string().url().max(500).optional().nullable(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  variants: z.array(z.object({ name: z.string().trim().min(1).max(40), price: money })).max(10).optional(),
  addons: z.array(z.object({ name: z.string().trim().min(1).max(60), price: money })).max(20).optional(),
});

async function replaceOptions(tx: Tx, tenantId: string, itemId: string, input: Partial<z.infer<typeof itemSchema>>) {
  if (input.variants) {
    await tx.query("delete from menu_item_variants where item_id = $1", [itemId]);
    for (const [i, v] of input.variants.entries()) {
      await tx.query("insert into menu_item_variants (tenant_id, item_id, name, price, sort_order) values ($1,$2,$3,$4,$5)",
        [tenantId, itemId, v.name, v.price, i]);
    }
  }
  if (input.addons) {
    await tx.query("delete from menu_item_addons where item_id = $1", [itemId]);
    for (const a of input.addons) {
      await tx.query("insert into menu_item_addons (tenant_id, item_id, name, price) values ($1,$2,$3,$4)", [tenantId, itemId, a.name, a.price]);
    }
  }
}

menuRouter.post("/items", requirePermission("menu.manage"), async (req, res) => {
  const input = itemSchema.parse(req.body);
  const auth = req.auth!;
  const item = await withContext(auth.db, async (tx) => {
    const row = (await tx.query(
      `insert into menu_items (tenant_id, category_id, name, description, price, tax_rate, food_type, station, image_url, sort_order)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [auth.tenantId, input.categoryId, input.name, input.description ?? null, input.price, input.taxRate, input.foodType,
        input.station, input.imageUrl ?? null, input.sortOrder ?? 0],
    )).rows[0];
    await replaceOptions(tx, auth.tenantId!, row.id, input);
    await audit(tx, req, { action: "menu.item_create", entity: "menu_item", entityId: row.id, meta: { name: input.name, price: input.price } });
    return row;
  });
  for (const o of auth.outletIds) publish({ kind: "menu", outletId: o });
  res.status(201).json({ item });
});

menuRouter.patch("/items/:id", requirePermission("menu.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = itemSchema.partial().parse(req.body);
  const auth = req.auth!;
  const item = await withContext(auth.db, async (tx) => {
    const row = (await tx.query(
      `update menu_items set category_id = coalesce($2, category_id), name = coalesce($3, name),
              description = case when $4::boolean then $5 else description end,
              price = coalesce($6, price), tax_rate = coalesce($7, tax_rate), food_type = coalesce($8, food_type),
              station = coalesce($9, station), is_active = coalesce($10, is_active), sort_order = coalesce($11, sort_order),
              image_url = case when $12::boolean then $13 else image_url end
        where id = $1 returning *`,
      [id, input.categoryId ?? null, input.name ?? null, input.description !== undefined, input.description ?? null,
        input.price ?? null, input.taxRate ?? null, input.foodType ?? null, input.station ?? null, input.isActive ?? null,
        input.sortOrder ?? null, input.imageUrl !== undefined, input.imageUrl ?? null],
    )).rows[0];
    if (!row) return null;
    await replaceOptions(tx, auth.tenantId!, id, input);
    await audit(tx, req, { action: "menu.item_update", entity: "menu_item", entityId: id, meta: input });
    return row;
  });
  if (!item) throw notFound("Item not found");
  for (const o of auth.outletIds) publish({ kind: "menu", outletId: o });
  res.json({ item });
});

/** Mark an item sold out (or back) at one outlet. Kitchen staff can do this too. */
menuRouter.put("/availability", async (req, res) => {
  const auth = req.auth!;
  if (!can(auth, "menu.manage") && !can(auth, "kds.view")) throw forbidden();
  const input = z.object({
    outletId: z.string().uuid(),
    itemId: z.string().uuid(),
    isAvailable: z.boolean(),
    priceOverride: money.nullable().optional(),
  }).parse(req.body);
  assertOutlet(auth, input.outletId);
  if (input.priceOverride !== undefined && !can(auth, "menu.manage")) throw forbidden("Only managers can change prices");
  await withContext(auth.db, async (tx) => {
    await tx.query(
      `insert into outlet_items (tenant_id, outlet_id, item_id, is_available, price_override) values ($1,$2,$3,$4,$5)
       on conflict (outlet_id, item_id) do update set is_available = excluded.is_available,
         price_override = case when $6::boolean then excluded.price_override else outlet_items.price_override end`,
      [auth.tenantId, input.outletId, input.itemId, input.isAvailable, input.priceOverride ?? null, input.priceOverride !== undefined],
    );
    await audit(tx, req, { action: "menu.availability", entity: "menu_item", entityId: input.itemId, outletId: input.outletId, meta: input });
  });
  publish({ kind: "menu", outletId: input.outletId });
  res.json({ ok: true });
});
