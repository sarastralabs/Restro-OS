// Seeds a Super Admin and two demo restaurants for local development. Safe to re-run.
// Demo logins (local dev only):
//   Super Admin       admin@restaurant-os.local / ChangeMe!2026   (from SEED_SUPERADMIN_* in .env)
//   Spice Garden      Restaurant ID SG883456 (restaurant no. 88) - owner@spicegarden.test / Owner!2026
//                     manager@spicegarden.test / Manager!2026  (Indiranagar outlet)
//                     Waiter app (mobile): Waiter ID 881001 (outlet 1, waiter 001) + PIN 1111
//                     Desktop counter PINs: Counter 881000 (Indiranagar) 5555, Counter 882000 (Koramangala) 6666
//                     (Kitchen 2222 and cashier 3333 are staff PINs; the desktop app accepts only counter PINs)
//   Urban Bites       Restaurant ID UB894210 (restaurant no. 89) - owner@urbanbites.test / Owner!2026
import pg from "pg";
import { hashPassword, pinLookup } from "../src/lib/security.ts";

const ownerUrl = process.env.OWNER_DATABASE_URL;
const adminEmail = process.env.SEED_SUPERADMIN_EMAIL;
const adminPassword = process.env.SEED_SUPERADMIN_PASSWORD;
if (!ownerUrl || !adminEmail || !adminPassword) {
  throw new Error("OWNER_DATABASE_URL, SEED_SUPERADMIN_EMAIL and SEED_SUPERADMIN_PASSWORD are required");
}

const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();

/** Demo restaurants use fixed numbers and IDs (restaurant 88 = SG883456) so the docs and tests can name them. */
async function upsertTenant(name: string, slug: string, plan: string, tenantNo: number) {
  const { rows } = await client.query(
    `insert into tenants (name, slug, plan, tenant_no) values ($1, $2, $3, $4)
     on conflict (slug) do update set name = excluded.name returning id`,
    [name, slug, plan, tenantNo],
  );
  await client.query("select setval('tenant_no_seq', greatest($1, (select last_value from tenant_no_seq)))", [tenantNo]);
  return rows[0].id as string;
}

async function upsertOutlet(tenantId: string, name: string, code: string, city: string, outletNo: number) {
  const { rows } = await client.query(
    `insert into outlets (tenant_id, name, code, city, outlet_no) values ($1, $2, $3, $4, $5)
     on conflict (tenant_id, code) do update set name = excluded.name returning id`,
    [tenantId, name, code, city, outletNo],
  );
  return rows[0].id as string;
}

async function upsertUser(u: {
  tenantId: string | null; name: string; role: string; email?: string; password?: string; pin?: string; outletIds?: string[]; staffCode?: string;
}) {
  const existing = u.email
    ? (await client.query("select id from users where lower(email) = lower($1)", [u.email])).rows[0]
    : (await client.query("select id from users where tenant_id = $1 and name = $2", [u.tenantId, u.name])).rows[0];
  let id: string = existing?.id;
  if (!id) {
    const { rows } = await client.query(
      `insert into users (tenant_id, name, email, password_hash, pin_lookup, role, staff_code)
       values ($1, $2, $3, $4, $5, $6, $7) returning id`,
      [u.tenantId, u.name, u.email ?? null, u.password ? await hashPassword(u.password) : null,
        u.pin && u.tenantId ? pinLookup(u.tenantId, u.pin) : null, u.role, u.staffCode ?? null],
    );
    id = rows[0].id;
  }
  for (const outletId of u.outletIds ?? []) {
    await client.query(
      "insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3) on conflict do nothing",
      [u.tenantId, id, outletId],
    );
  }
  return id;
}

type SeedItem = [name: string, price: number, foodType: string, opts?: { station?: string; desc?: string; variants?: [string, number][]; addons?: [string, number][] }];

const DEMO_MENU: Record<string, SeedItem[]> = {
  Starters: [
    ["Paneer Tikka", 280, "veg", { desc: "Cottage cheese, tandoor-charred", station: "tandoor" }],
    ["Chicken 65", 320, "non_veg", { desc: "Spicy fried chicken, curry leaves" }],
    ["Veg Manchurian", 240, "veg", { variants: [["Half", 160], ["Full", 240]] }],
    ["Masala Papad", 60, "veg"],
  ],
  "Main Course": [
    ["Butter Chicken", 380, "non_veg", { variants: [["Half", 240], ["Full", 380]], addons: [["Extra butter", 30]] }],
    ["Paneer Butter Masala", 320, "veg", { addons: [["Extra paneer", 60]] }],
    ["Dal Makhani", 260, "veg"],
    ["Chicken Biryani", 340, "non_veg", { addons: [["Raita", 40], ["Extra egg", 25]] }],
    ["Veg Biryani", 280, "veg", { addons: [["Raita", 40]] }],
  ],
  Breads: [
    ["Butter Naan", 60, "veg", { station: "tandoor" }],
    ["Garlic Naan", 75, "veg", { station: "tandoor" }],
    ["Tandoori Roti", 40, "veg", { station: "tandoor" }],
  ],
  Beverages: [
    ["Fresh Lime Soda", 90, "veg", { station: "bar", variants: [["Sweet", 90], ["Salted", 90]] }],
    ["Masala Chaas", 70, "veg", { station: "bar" }],
    ["Cold Coffee", 140, "veg", { station: "bar", addons: [["Ice cream", 40]] }],
  ],
  Desserts: [
    ["Gulab Jamun", 90, "veg"],
    ["Kulfi", 110, "veg"],
  ],
};

async function seedMenuAndTables(tenantId: string, outletIds: string[]) {
  const has = (await client.query("select 1 from menu_categories where tenant_id = $1 limit 1", [tenantId])).rows[0];
  if (!has) {
    let catOrder = 0;
    for (const [category, items] of Object.entries(DEMO_MENU)) {
      const cat = (await client.query(
        "insert into menu_categories (tenant_id, name, sort_order) values ($1, $2, $3) returning id",
        [tenantId, category, catOrder++],
      )).rows[0].id;
      let itemOrder = 0;
      for (const [name, price, foodType, opts = {}] of items) {
        const item = (await client.query(
          `insert into menu_items (tenant_id, category_id, name, description, price, food_type, station, sort_order)
           values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
          [tenantId, cat, name, opts.desc ?? null, price, foodType, opts.station ?? "kitchen", itemOrder++],
        )).rows[0].id;
        for (const [i, [vName, vPrice]] of (opts.variants ?? []).entries()) {
          await client.query("insert into menu_item_variants (tenant_id, item_id, name, price, sort_order) values ($1,$2,$3,$4,$5)",
            [tenantId, item, vName, vPrice, i]);
        }
        for (const [aName, aPrice] of opts.addons ?? []) {
          await client.query("insert into menu_item_addons (tenant_id, item_id, name, price) values ($1,$2,$3,$4)", [tenantId, item, aName, aPrice]);
        }
      }
    }
  }
  const [first, ...rest] = outletIds;
  await client.query(
    `insert into dining_tables (tenant_id, outlet_id, name, area, seats, sort_order)
     select $1, $2, 'T' || n, case when n <= 6 then 'Main' else 'Rooftop' end, case when n % 3 = 0 then 6 else 4 end, n
       from generate_series(1, 10) n on conflict (outlet_id, name) do nothing`,
    [tenantId, first],
  );
  await client.query("update outlets set service_charge_pct = 5 where id = $1", [first]);
  for (const o of rest) {
    await client.query(
      `insert into dining_tables (tenant_id, outlet_id, name, area, seats, sort_order)
       select $1, $2, 'T' || n, 'Main', 4, n from generate_series(1, 6) n on conflict (outlet_id, name) do nothing`,
      [tenantId, o],
    );
  }
}

/** The outlet's counter PIN (desktop app sign-in), as the owner sets it under Outlets. */
async function seedCounterPin(tenantId: string, outletId: string, outletName: string, pin: string) {
  const has = (await client.query("select 1 from users where counter_outlet_id = $1", [outletId])).rows[0];
  if (has) return;
  const { rows } = await client.query(
    `insert into users (tenant_id, name, pin_lookup, role, counter_outlet_id, staff_code)
     select $1, $2, $3, 'cashier', $4, t.tenant_no::text || o.outlet_no::text || '000'
       from outlets o join tenants t on t.id = o.tenant_id where o.id = $4 returning id`,
    [tenantId, `${outletName} Counter`, pinLookup(tenantId, pin), outletId],
  );
  await client.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3)", [tenantId, rows[0].id, outletId]);
}

/**
 * Kitchen screen demo: Spice Garden gets the "Kitchen display" feature, Indiranagar turns its kitchen screen on with
 * kitchen PIN 7777 (Koramangala stays without one). Only the first time, so later changes are kept.
 */
async function seedKitchenScreen(tenantId: string, outletId: string, outletName: string, pin: string) {
  const has = (await client.query("select 1 from users where kitchen_outlet_id = $1", [outletId])).rows[0];
  if (has) return;
  await client.query(
    `update tenants set feature_overrides = feature_overrides || '{"kitchen_display": true}'::jsonb
      where id = $1 and not feature_overrides ? 'kitchen_display'`,
    [tenantId],
  );
  await client.query("update outlets set kitchen_screen = true where id = $1", [outletId]);
  const { rows } = await client.query(
    "insert into users (tenant_id, name, pin_lookup, role, kitchen_outlet_id) values ($1, $2, $3, 'kitchen', $4) returning id",
    [tenantId, `${outletName} Kitchen`, pinLookup(tenantId, pin), outletId],
  );
  await client.query("insert into user_outlets (tenant_id, user_id, outlet_id) values ($1, $2, $3)", [tenantId, rows[0].id, outletId]);
}

/** Demo of time-based menus and channel prices: Breakfast 07:00–11:00, Masala Dosa dearer for takeaway/delivery. */
async function seedBreakfast(tenantId: string) {
  const has = (await client.query("select 1 from menu_categories where tenant_id = $1 and name = 'Breakfast'", [tenantId])).rows[0];
  if (has) return;
  const cat = (await client.query(
    `insert into menu_categories (tenant_id, name, sort_order, available_from, available_to)
     values ($1, 'Breakfast', -1, '07:00', '11:00') returning id`,
    [tenantId],
  )).rows[0].id;
  const items: [string, number, string, object][] = [
    ["Masala Dosa", 120, "Crispy dosa, potato masala, chutney, sambar", { takeaway: 130, delivery: 140 }],
    ["Idli Vada", 90, "Two idlis, one vada, chutney, sambar", {}],
    ["Filter Coffee", 40, "", { delivery: 50 }],
  ];
  for (const [i, [name, price, desc, cp]] of items.entries()) {
    await client.query(
      `insert into menu_items (tenant_id, category_id, name, description, price, food_type, station, sort_order, channel_prices)
       values ($1, $2, $3, $4, $5, 'veg', 'kitchen', $6, $7)`,
      [tenantId, cat, name, desc || null, price, i, JSON.stringify(cp)],
    );
  }
}

/** Two set meals in a "Combos" category. Skipped if the category exists, so owners' edits are kept. */
async function seedCombos(tenantId: string) {
  const has = (await client.query("select 1 from menu_categories where tenant_id = $1 and name = 'Combos'", [tenantId])).rows[0];
  if (has) return;
  const cat = (await client.query(
    "insert into menu_categories (tenant_id, name, sort_order) values ($1, 'Combos', 0) returning id",
    [tenantId],
  )).rows[0].id;
  const dish = async (name: string) =>
    (await client.query("select id from menu_items where tenant_id = $1 and name = $2 limit 1", [tenantId, name])).rows[0]?.id as string | undefined;
  type Group = [name: string, min: number, max: number, options: [dish: string, extra: number][]];
  const combos: [name: string, price: number, foodType: string, desc: string, groups: Group[]][] = [
    ["Veg Thali", 299, "veg", "One curry, two breads and a sweet", [
      ["Curry", 1, 1, [["Dal Makhani", 0], ["Paneer Butter Masala", 40]]],
      ["Breads", 2, 2, [["Butter Naan", 0], ["Garlic Naan", 10], ["Tandoori Roti", 0]]],
      ["Sweet", 1, 1, [["Gulab Jamun", 0]]],
    ]],
    ["Biryani Meal", 329, "non_veg", "Biryani with a drink", [
      ["Biryani", 1, 1, [["Chicken Biryani", 0], ["Veg Biryani", 0]]],
      ["Drink", 1, 1, [["Masala Chaas", 0], ["Cold Coffee", 30]]],
    ]],
  ];
  for (const [n, [name, price, foodType, desc, groups]] of combos.entries()) {
    const combo = (await client.query(
      `insert into menu_items (tenant_id, category_id, name, description, price, food_type, station, sort_order, is_combo)
       values ($1, $2, $3, $4, $5, $6, 'kitchen', $7, true) returning id`,
      [tenantId, cat, name, desc, price, foodType, n],
    )).rows[0].id;
    for (const [gi, [gname, min, max, options]] of groups.entries()) {
      const group = (await client.query(
        "insert into menu_combo_groups (tenant_id, combo_id, name, min_choose, max_choose, sort_order) values ($1,$2,$3,$4,$5,$6) returning id",
        [tenantId, combo, gname, min, max, gi],
      )).rows[0].id;
      for (const [oi, [optName, extra]] of options.entries()) {
        const id = await dish(optName);
        if (id) await client.query(
          "insert into menu_combo_options (tenant_id, group_id, item_id, extra_price, sort_order) values ($1,$2,$3,$4,$5)",
          [tenantId, group, id, extra, oi],
        );
      }
    }
  }
}

/** Demo allergens, diet tags and spice levels. Only fills dishes that have none yet, so owners' edits are kept. */
/** "Goes well with": breads with curries, a drink with every main course, dessert after biryani. Only when none are set. */
async function seedUpsells(tenantId: string) {
  const { rows } = await client.query("select count(*)::int as n from upsell_rules where tenant_id = $1", [tenantId]);
  if (rows[0].n > 0) return;
  const rules: [type: "item" | "category", source: string, suggest: string[]][] = [
    ["item", "Butter Chicken", ["Butter Naan", "Garlic Naan"]],
    ["item", "Paneer Butter Masala", ["Garlic Naan", "Butter Naan"]],
    ["item", "Dal Makhani", ["Tandoori Roti", "Butter Naan"]],
    ["item", "Chicken Biryani", ["Masala Chaas", "Gulab Jamun"]],
    ["item", "Veg Biryani", ["Masala Chaas", "Gulab Jamun"]],
    ["category", "Main Course", ["Masala Chaas", "Fresh Lime Soda"]],
  ];
  for (const [type, source, suggest] of rules) {
    const src = (await client.query(
      type === "item" ? "select id from menu_items where tenant_id = $1 and name = $2 limit 1" : "select id from menu_categories where tenant_id = $1 and name = $2 limit 1",
      [tenantId, source],
    )).rows[0];
    if (!src) continue;
    for (const [n, name] of suggest.entries()) {
      await client.query(
        `insert into upsell_rules (tenant_id, source_type, source_id, suggested_item_id, sort_order)
         select $1, $2, $3, id, $5 from menu_items where tenant_id = $1 and name = $4 limit 1 on conflict do nothing`,
        [tenantId, type, src.id, name, n],
      );
    }
  }
}

async function seedDishTags(tenantId: string) {
  const tags: Record<string, { allergens?: string[]; diet?: string[]; spice?: number }> = {
    "Paneer Tikka": { allergens: ["dairy"], diet: ["chefs_special"], spice: 2 },
    "Chicken 65": { spice: 3 },
    "Veg Manchurian": { allergens: ["soy", "gluten"], spice: 2 },
    "Butter Chicken": { allergens: ["dairy", "nuts"], spice: 1 },
    "Paneer Butter Masala": { allergens: ["dairy", "nuts"], spice: 1 },
    "Dal Makhani": { allergens: ["dairy"] },
    "Chicken Biryani": { allergens: ["dairy"], spice: 2 },
    "Veg Biryani": { allergens: ["nuts"], spice: 2 },
    "Butter Naan": { allergens: ["gluten", "dairy"] },
    "Garlic Naan": { allergens: ["gluten", "dairy"] },
    "Tandoori Roti": { allergens: ["gluten"], diet: ["vegan", "jain"] },
    "Masala Chaas": { allergens: ["dairy"], diet: ["jain"] },
    "Cold Coffee": { allergens: ["dairy"] },
    "Gulab Jamun": { allergens: ["dairy", "gluten"] },
    "Kulfi": { allergens: ["dairy", "nuts"], diet: ["new"] },
    "Idli Vada": { diet: ["vegan"] },
  };
  for (const [name, t] of Object.entries(tags)) {
    await client.query(
      `update menu_items set allergens = $3, diet_tags = $4, spice_level = $5
        where tenant_id = $1 and name = $2 and allergens = '{}' and diet_tags = '{}' and spice_level = 0`,
      [tenantId, name, t.allergens ?? [], t.diet ?? [], t.spice ?? 0],
    );
  }
}

try {
  await client.query("begin");
  await upsertUser({ tenantId: null, name: "Platform Admin", role: "super_admin", email: adminEmail, password: adminPassword });

  const spice = await upsertTenant("Spice Garden", "sg883456", "growth", 88);
  const ind = await upsertOutlet(spice, "Spice Garden Indiranagar", "BLR-IND", "Bengaluru", 1);
  const kor = await upsertOutlet(spice, "Spice Garden Koramangala", "BLR-KOR", "Bengaluru", 2);
  await upsertUser({ tenantId: spice, name: "Asha Rao", role: "owner", email: "owner@spicegarden.test", password: "Owner!2026" });
  await upsertUser({ tenantId: spice, name: "Vikram Shetty", role: "manager", email: "manager@spicegarden.test", password: "Manager!2026", outletIds: [ind] });
  await upsertUser({ tenantId: spice, name: "Ravi (Waiter)", role: "waiter", pin: "1111", outletIds: [ind], staffCode: "881001" });
  await upsertUser({ tenantId: spice, name: "Lakshmi (Kitchen)", role: "kitchen", pin: "2222", outletIds: [ind] });
  await upsertUser({ tenantId: spice, name: "Imran (Cashier)", role: "cashier", pin: "3333", outletIds: [kor] });

  await seedMenuAndTables(spice, [ind, kor]);
  await seedCounterPin(spice, ind, "Spice Garden Indiranagar", "5555");
  await seedCounterPin(spice, kor, "Spice Garden Koramangala", "6666");
  await seedKitchenScreen(spice, ind, "Spice Garden Indiranagar", "7777");
  await seedBreakfast(spice);
  await seedDishTags(spice);
  await seedUpsells(spice);
  await seedCombos(spice);

  const urban = await upsertTenant("Urban Bites", "ub894210", "trial", 89);
  await upsertOutlet(urban, "Urban Bites Andheri", "MUM-AND", "Mumbai", 1);
  await upsertUser({ tenantId: urban, name: "Neha Kapoor", role: "owner", email: "owner@urbanbites.test", password: "Owner!2026" });

  await client.query("commit");
  console.log("seed complete");
} catch (err) {
  await client.query("rollback");
  throw err;
} finally {
  await client.end();
}
