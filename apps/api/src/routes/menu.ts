import { Router } from "express";
import { z } from "zod";
import { withContext, type Tx } from "../db.ts";
import { assertOutlet, can, requireAuth, requirePermission, requireTenantUser } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { badRequest, forbidden, notFound } from "../lib/http.ts";
import { publish } from "../realtime.ts";
import { decodeImage } from "../lib/images.ts";
import { ALLERGEN_KEYS, DIET_TAG_KEYS } from "@ros/shared";

export const menuRouter = Router();
menuRouter.use(requireAuth, requireTenantUser);

/** Full menu tree. With an outlet, availability and price overrides for that outlet are applied. */
export async function loadMenu(tx: Tx, outletId: string | null, opts: { activeOnly: boolean }) {
  // open_now: is the category being served right now at this outlet (its own time zone)? Without an outlet: yes.
  const categories = (await tx.query(
    `select c.id, c.name, c.sort_order, c.is_active,
            to_char(c.available_from, 'HH24:MI') as available_from, to_char(c.available_to, 'HH24:MI') as available_to,
            c.available_days,
            case when $1::uuid is null then true
                 else menu_category_open(c.available_from, c.available_to, c.available_days, (select timezone from outlets where id = $1)) end as open_now
       from menu_categories c ${opts.activeOnly ? "where c.is_active" : ""} order by c.sort_order, c.name`,
    [outletId],
  )).rows;
  const items = (await tx.query(
    `select mi.id, mi.category_id, mi.name, mi.description, mi.price as base_price,
            coalesce(oi.price_override, mi.price) as price, mi.channel_prices, mi.tax_rate, mi.food_type, mi.station,
            case when mi.photo is not null then '/public/menu-photos/' || mi.id || '?v=' || mi.photo_version end as photo_url,
            mi.allergens, mi.diet_tags, mi.spice_level,
            mi.is_active, mi.is_combo, mi.sort_order, coalesce(oi.is_available, true) as is_available
       from menu_items mi
       left join outlet_items oi on oi.item_id = mi.id and oi.outlet_id = $1
      ${opts.activeOnly ? "where mi.is_active" : ""}
      order by mi.sort_order, mi.name`,
    [outletId],
  )).rows;
  const variants = (await tx.query("select id, item_id, name, price, channel_prices from menu_item_variants order by sort_order, price")).rows;
  const addons = (await tx.query("select id, item_id, name, price from menu_item_addons order by name")).rows;
  const rules = (await tx.query<{ source_type: string; source_id: string; suggested_item_id: string }>(
    "select source_type, source_id, suggested_item_id from upsell_rules order by sort_order, created_at",
  )).rows;
  const rulesFor = (type: string, id: string) => rules.filter((r) => r.source_type === type && r.source_id === id).map((r) => r.suggested_item_id);
  const listed = new Set(items.map((i) => i.id));
  // Combos: choice groups and their dishes. A dish inside a combo is offered even outside its own category's hours.
  const groups = (await tx.query("select id, combo_id, name, min_choose, max_choose from menu_combo_groups order by sort_order")).rows;
  const options = (await tx.query(
    `select co.group_id, co.item_id, co.extra_price, mi.name, mi.food_type, mi.is_active, coalesce(oi.is_available, true) as is_available
       from menu_combo_options co join menu_items mi on mi.id = co.item_id
       left join outlet_items oi on oi.item_id = mi.id and oi.outlet_id = $1
      order by co.sort_order`,
    [outletId],
  )).rows;
  const comboGroups = (comboId: string) => groups.filter((g) => g.combo_id === comboId).map((g) => ({
    id: g.id, name: g.name, min: g.min_choose, max: g.max_choose,
    options: options.filter((o) => o.group_id === g.id).map((o) => ({
      item_id: o.item_id, name: o.name, food_type: o.food_type, extra_price: o.extra_price, is_available: o.is_active && o.is_available,
    })),
  }));
  return categories.map((c) => {
    const categorySuggest = rulesFor("category", c.id);
    return {
      ...c,
      /** Suggested with every dish in this category (owner's setting). */
      suggest_ids: categorySuggest,
      items: items
        .filter((i) => i.category_id === c.id)
        .map((i) => {
          const own = rulesFor("item", i.id);
          const combo = i.is_combo ? comboGroups(i.id) : [];
          return {
            ...i,
            combo_groups: combo,
            // A combo is sold out when a group can't be filled from what's in stock.
            is_available: i.is_available && combo.every((g) => g.options.filter((o: { is_available: boolean }) => o.is_available).length >= g.min),
            variants: variants.filter((v) => v.item_id === i.id),
            addons: addons.filter((a) => a.item_id === i.id),
            /** This dish's own suggestions (owner's setting). */
            suggest_ids: own,
            /** What apps show: own first, then the category's; never itself; up to 4. Apps also skip sold-out,
             *  not-served-now and already-ordered dishes. */
            suggestions: [...new Set([...own, ...categorySuggest])].filter((id) => id !== i.id && listed.has(id)).slice(0, 4),
          };
        }),
    };
  });
}

const suggestionsSchema = z.object({ itemIds: z.array(z.string().uuid()).max(6) });

/** Replaces the suggestions for a dish or a category. */
async function saveSuggestions(tx: Tx, tenantId: string, sourceType: "item" | "category", sourceId: string, itemIds: string[]) {
  const ids = [...new Set(itemIds)].filter((id) => id !== sourceId);
  if (ids.length) {
    const found = (await tx.query("select id from menu_items where id = any($1::uuid[])", [ids])).rows.length;
    if (found !== ids.length) throw badRequest("A suggested dish is not on this menu");
  }
  await tx.query("delete from upsell_rules where source_type = $1 and source_id = $2", [sourceType, sourceId]);
  for (const [i, id] of ids.entries()) {
    await tx.query(
      "insert into upsell_rules (tenant_id, source_type, source_id, suggested_item_id, sort_order) values ($1, $2, $3, $4, $5)",
      [tenantId, sourceType, sourceId, id, i],
    );
  }
}

menuRouter.get("/", requirePermission("menu.view"), async (req, res) => {
  const auth = req.auth!;
  const outletId = req.query.outletId ? z.string().uuid().parse(req.query.outletId) : null;
  if (outletId) assertOutlet(auth, outletId);
  const categories = await withContext(auth.db, (tx) => loadMenu(tx, outletId, { activeOnly: !can(auth, "menu.manage") }));
  res.json({ categories });
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM, e.g. 07:00");
const categorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
  /** Served between these times (outlet's local time). Both null = all day. */
  availableFrom: hhmm.nullable().optional(),
  availableTo: hhmm.nullable().optional(),
  /** ISO weekdays 1 = Mon … 7 = Sun. null = every day. */
  availableDays: z.array(z.number().int().min(1).max(7)).min(1).max(7).nullable().optional(),
}).refine((v) => (v.availableFrom === undefined) === (v.availableTo === undefined) && (v.availableFrom === null) === (v.availableTo === null), {
  message: "Set both a start and an end time, or neither",
  path: ["availableTo"],
}).refine((v) => !v.availableFrom || v.availableFrom !== v.availableTo, { message: "Start and end time can't be the same", path: ["availableTo"] });

const days = (d: number[] | null | undefined) => (d ? [...new Set(d)].sort() : d);

menuRouter.post("/categories", requirePermission("menu.manage"), async (req, res) => {
  const input = categorySchema.parse(req.body);
  const auth = req.auth!;
  const category = await withContext(auth.db, async (tx) => {
    const row = (await tx.query(
      `insert into menu_categories (tenant_id, name, sort_order, available_from, available_to, available_days)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [auth.tenantId, input.name, input.sortOrder ?? 0, input.availableFrom ?? null, input.availableTo ?? null, days(input.availableDays) ?? null],
    )).rows[0];
    await audit(tx, req, { action: "menu.category_create", entity: "menu_category", entityId: row.id });
    return row;
  });
  res.status(201).json({ category });
});

menuRouter.patch("/categories/:id", requirePermission("menu.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = categorySchema.innerType().innerType().partial().parse(req.body);
  if ((input.availableFrom === undefined) !== (input.availableTo === undefined) || (input.availableFrom === null) !== (input.availableTo === null)) {
    throw badRequest("Set both a start and an end time, or neither");
  }
  if (input.availableFrom && input.availableFrom === input.availableTo) throw badRequest("Start and end time can't be the same");
  const auth = req.auth!;
  const category = await withContext(auth.db, async (tx) => {
    const row = (await tx.query(
      `update menu_categories set name = coalesce($2, name), sort_order = coalesce($3, sort_order), is_active = coalesce($4, is_active),
              available_from = case when $5::boolean then $6::time else available_from end,
              available_to = case when $5::boolean then $7::time else available_to end,
              available_days = case when $8::boolean then $9::smallint[] else available_days end
        where id = $1 returning *`,
      [id, input.name ?? null, input.sortOrder ?? null, input.isActive ?? null,
        input.availableFrom !== undefined, input.availableFrom ?? null, input.availableTo ?? null,
        input.availableDays !== undefined, days(input.availableDays) ?? null],
    )).rows[0];
    if (row) await audit(tx, req, { action: "menu.category_update", entity: "menu_category", entityId: id, meta: input });
    return row;
  });
  if (!category) throw notFound("Category not found");
  res.json({ category });
});

const money = z.number().min(0).max(1_000_000);
/** Takeaway / delivery prices; a missing or null channel uses the normal price. */
const channelPrices = z.object({ takeaway: money.nullable().optional(), delivery: money.nullable().optional() }).strict()
  .transform((v) => Object.fromEntries(Object.entries(v).filter(([, p]) => p !== null && p !== undefined)));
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
  channelPrices: channelPrices.optional(),
  allergens: z.array(z.enum(ALLERGEN_KEYS as [string, ...string[]])).max(9).optional(),
  dietTags: z.array(z.enum(DIET_TAG_KEYS as [string, ...string[]])).max(4).optional(),
  spiceLevel: z.number().int().min(0).max(3).optional(),
  variants: z.array(z.object({ name: z.string().trim().min(1).max(40), price: money, channelPrices: channelPrices.optional() })).max(10).optional(),
  addons: z.array(z.object({ name: z.string().trim().min(1).max(60), price: money })).max(20).optional(),
});

async function replaceOptions(tx: Tx, tenantId: string, itemId: string, input: Partial<z.infer<typeof itemSchema>>) {
  if (input.variants?.length) {
    const combo = (await tx.query("select is_combo from menu_items where id = $1", [itemId])).rows[0]?.is_combo;
    if (combo) throw badRequest("A combo can't have sizes. Use a choice group instead.");
    const inCombo = (await tx.query("select 1 from menu_combo_options where item_id = $1 limit 1", [itemId])).rows[0];
    if (inCombo) throw badRequest("This dish is part of a combo, so it can't have sizes. Remove it from the combo first.");
  }
  if (input.variants) {
    await tx.query("delete from menu_item_variants where item_id = $1", [itemId]);
    for (const [i, v] of input.variants.entries()) {
      await tx.query("insert into menu_item_variants (tenant_id, item_id, name, price, sort_order, channel_prices) values ($1,$2,$3,$4,$5,$6)",
        [tenantId, itemId, v.name, v.price, i, JSON.stringify(v.channelPrices ?? {})]);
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
      `insert into menu_items (tenant_id, category_id, name, description, price, tax_rate, food_type, station, image_url, sort_order, channel_prices, allergens, diet_tags, spice_level)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id, name`,
      [auth.tenantId, input.categoryId, input.name, input.description ?? null, input.price, input.taxRate, input.foodType,
        input.station, input.imageUrl ?? null, input.sortOrder ?? 0, JSON.stringify(input.channelPrices ?? {}),
        [...new Set(input.allergens ?? [])], [...new Set(input.dietTags ?? [])], input.spiceLevel ?? 0],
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
              image_url = case when $12::boolean then $13 else image_url end,
              channel_prices = coalesce($14::jsonb, channel_prices),
              allergens = coalesce($15::text[], allergens), diet_tags = coalesce($16::text[], diet_tags),
              spice_level = coalesce($17, spice_level)
        where id = $1 returning id, name`,
      [id, input.categoryId ?? null, input.name ?? null, input.description !== undefined, input.description ?? null,
        input.price ?? null, input.taxRate ?? null, input.foodType ?? null, input.station ?? null, input.isActive ?? null,
        input.sortOrder ?? null, input.imageUrl !== undefined, input.imageUrl ?? null,
        input.channelPrices ? JSON.stringify(input.channelPrices) : null,
        input.allergens ? [...new Set(input.allergens)] : null, input.dietTags ? [...new Set(input.dietTags)] : null, input.spiceLevel ?? null],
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

/**
 * Dish photo: the dashboard shrinks it in the browser first (max ~800 px); stored up to 600 KB.
 * The version in the photo URL changes on every upload so guests' browsers never show a stale photo.
 */
menuRouter.put("/items/:id/photo", requirePermission("menu.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { imageBase64 } = z.object({ imageBase64: z.string().min(20).max(850_000) }).parse(req.body);
  const { data, mime } = decodeImage(imageBase64, 600_000, "The photo");
  const auth = req.auth!;
  const row = await withContext(auth.db, async (tx) => {
    const r = (await tx.query(
      `update menu_items set photo = $2, photo_mime = $3, photo_version = photo_version + 1
        where id = $1 returning id, photo_version`,
      [id, data, mime],
    )).rows[0];
    if (r) await audit(tx, req, { action: "menu.item_photo", entity: "menu_item", entityId: id, meta: { bytes: data.length, mime } });
    return r;
  });
  if (!row) throw notFound("Item not found");
  for (const o of auth.outletIds) publish({ kind: "menu", outletId: o });
  res.json({ photoUrl: `/public/menu-photos/${id}?v=${row.photo_version}` });
});

menuRouter.delete("/items/:id/photo", requirePermission("menu.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const auth = req.auth!;
  const row = await withContext(auth.db, async (tx) => {
    const r = (await tx.query(
      "update menu_items set photo = null, photo_mime = null, photo_version = photo_version + 1 where id = $1 returning id",
      [id],
    )).rows[0];
    if (r) await audit(tx, req, { action: "menu.item_photo_removed", entity: "menu_item", entityId: id });
    return r;
  });
  if (!row) throw notFound("Item not found");
  for (const o of auth.outletIds) publish({ kind: "menu", outletId: o });
  res.json({ ok: true });
});

/** "Goes well with" for one dish. */
menuRouter.put("/items/:id/suggestions", requirePermission("menu.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { itemIds } = suggestionsSchema.parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const exists = (await tx.query("select 1 from menu_items where id = $1", [id])).rows[0];
    if (!exists) throw notFound("Item not found");
    await saveSuggestions(tx, auth.tenantId!, "item", id, itemIds);
    await audit(tx, req, { action: "menu.suggestions", entity: "menu_item", entityId: id, meta: { itemIds } });
  });
  for (const o of auth.outletIds) publish({ kind: "menu", outletId: o });
  res.json({ ok: true });
});

const comboSchema = z.object({
  groups: z.array(z.object({
    name: z.string().trim().min(1).max(60),
    min: z.number().int().min(0).max(10),
    max: z.number().int().min(1).max(10),
    options: z.array(z.object({ itemId: z.string().uuid(), extraPrice: money.default(0) })).min(1).max(20),
  }).refine((g) => g.min <= g.max, "Minimum can't be more than maximum")
    .refine((g) => g.max <= g.options.length, "Can't choose more dishes than the group has")
    .refine((g) => new Set(g.options.map((o) => o.itemId)).size === g.options.length, "A dish is listed twice in a group")).max(8),
});

/** Makes a dish a combo / set meal (or back to a normal dish with no groups). The combo's own price covers it. */
menuRouter.put("/items/:id/combo", requirePermission("menu.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { groups } = comboSchema.parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const exists = (await tx.query("select 1 from menu_items where id = $1 for update", [id])).rows[0];
    if (!exists) throw notFound("Item not found");
    if (groups.length) {
      const sizes = (await tx.query("select 1 from menu_item_variants where item_id = $1 limit 1", [id])).rows[0];
      if (sizes) throw badRequest("Remove this dish's sizes before making it a combo");
      const inside = (await tx.query("select 1 from menu_combo_options where item_id = $1 limit 1", [id])).rows[0];
      if (inside) throw badRequest("This dish is part of another combo, so it can't be a combo itself");
      const ids = [...new Set(groups.flatMap((g) => g.options.map((o) => o.itemId)))];
      if (ids.includes(id)) throw badRequest("A combo can't include itself");
      const found = (await tx.query("select id, is_combo from menu_items where id = any($1::uuid[])", [ids])).rows;
      if (found.length !== ids.length) throw badRequest("A dish in this combo is not on the menu");
      if (found.some((f) => f.is_combo)) throw badRequest("A combo can't include another combo");
      const sized = (await tx.query("select distinct mi.name from menu_item_variants v join menu_items mi on mi.id = v.item_id where v.item_id = any($1::uuid[])", [ids])).rows;
      if (sized.length) throw badRequest(`Dishes with sizes can't go in a combo: ${sized.map((r) => r.name).join(", ")}`);
    }
    await tx.query("delete from menu_combo_groups where combo_id = $1", [id]);
    for (const [gi, g] of groups.entries()) {
      const groupId = (await tx.query(
        "insert into menu_combo_groups (tenant_id, combo_id, name, min_choose, max_choose, sort_order) values ($1,$2,$3,$4,$5,$6) returning id",
        [auth.tenantId, id, g.name, g.min, g.max, gi],
      )).rows[0].id;
      for (const [oi, o] of g.options.entries()) {
        await tx.query(
          "insert into menu_combo_options (tenant_id, group_id, item_id, extra_price, sort_order) values ($1,$2,$3,$4,$5)",
          [auth.tenantId, groupId, o.itemId, o.extraPrice, oi],
        );
      }
    }
    await tx.query("update menu_items set is_combo = $2 where id = $1", [id, groups.length > 0]);
    await audit(tx, req, { action: "menu.combo", entity: "menu_item", entityId: id, meta: { groups: groups.length } });
  });
  for (const o of auth.outletIds) publish({ kind: "menu", outletId: o });
  res.json({ ok: true });
});

/** "Goes well with" for every dish in a category (e.g. drinks with all main courses). */
menuRouter.put("/categories/:id/suggestions", requirePermission("menu.manage"), async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const { itemIds } = suggestionsSchema.parse(req.body);
  const auth = req.auth!;
  await withContext(auth.db, async (tx) => {
    const exists = (await tx.query("select 1 from menu_categories where id = $1", [id])).rows[0];
    if (!exists) throw notFound("Category not found");
    await saveSuggestions(tx, auth.tenantId!, "category", id, itemIds);
    await audit(tx, req, { action: "menu.suggestions", entity: "menu_category", entityId: id, meta: { itemIds } });
  });
  for (const o of auth.outletIds) publish({ kind: "menu", outletId: o });
  res.json({ ok: true });
});
