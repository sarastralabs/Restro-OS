// Combos / set meals: setup rules, menu shape, server-side pricing of choices, stock, and what the order stores.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let tenantId = "";
let outletId = "";
let categoryId = "";
const ids: Record<string, string> = {};
const groupIds: Record<string, string> = {};

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body };
}

const menuItem = async (id: string) =>
  (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories.flatMap((c: any) => c.items).find((i: any) => i.id === id);

const order = (items: unknown[]) => call("/orders", { method: "POST", token: owner, body: { outletId, type: "takeaway", customerName: "Combo test", items } });

const setStock = (itemId: string, isAvailable: boolean) =>
  call("/menu/availability", { method: "PUT", token: owner, body: { outletId, itemId, isAvailable } });

const thali = () => ({
  groups: [
    { name: "Curry", min: 1, max: 1, options: [{ itemId: ids.dal }, { itemId: ids.chicken, extraPrice: 40 }] },
    { name: "Breads", min: 2, max: 2, options: [{ itemId: ids.naan }, { itemId: ids.roti }] },
    { name: "Dessert", min: 1, max: 1, options: [{ itemId: ids.sweet }] },
  ],
});

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } });
  owner = login.body.token;
  tenantId = login.body.user.tenantId;
  outletId = (await call("/outlets", { token: owner })).body.outlets.find((o: any) => o.code === "BLR-IND").id;
  categoryId = (await call("/menu/categories", { method: "POST", token: owner, body: { name: `Test Combos ${Date.now()}` } })).body.category.id;
  const dishes: [string, number, string][] = [
    ["thali", 299, "veg"], ["dal", 200, "veg"], ["chicken", 300, "non_veg"], ["naan", 60, "veg"], ["roti", 40, "veg"], ["sweet", 90, "veg"], ["other", 100, "veg"],
  ];
  for (const [key, price, foodType] of dishes) {
    const r = await call("/menu/items", { method: "POST", token: owner, body: { categoryId, name: `Test ${key}`, price, foodType } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids[key] = r.body.item.id;
  }
});

after(async () => {
  await withContext({ tenantId, isSuperAdmin: false }, async (tx) => {
    await tx.query("delete from orders where id in (select order_id from order_items where item_id = any($1::uuid[]))", [Object.values(ids)]);
    await tx.query("delete from outlet_items where item_id = any($1::uuid[])", [Object.values(ids)]);
    if (categoryId) await tx.query("delete from menu_categories where id = $1", [categoryId]);
  });
  server.close();
  await pool.end();
});

describe("combos", () => {
  it("checks the setup", async () => {
    const put = (id: string, body: unknown) => call(`/menu/items/${id}/combo`, { method: "PUT", token: owner, body });
    let r = await put(ids.thali, { groups: [{ name: "Self", min: 1, max: 1, options: [{ itemId: ids.thali }] }] });
    assert.equal(r.status, 400, "can't include itself");
    r = await put(ids.thali, { groups: [{ name: "Too many", min: 1, max: 3, options: [{ itemId: ids.dal }, { itemId: ids.naan }] }] });
    assert.equal(r.status, 400, "max more than options");
    r = await put(ids.thali, { groups: [{ name: "Bad", min: 2, max: 1, options: [{ itemId: ids.dal }, { itemId: ids.naan }] }] });
    assert.equal(r.status, 400, "min over max");
    r = await put(ids.thali, thali());
    assert.equal(r.status, 200, JSON.stringify(r.body));

    // No combos inside combos, either way round.
    r = await put(ids.other, { groups: [{ name: "Meal", min: 1, max: 1, options: [{ itemId: ids.thali }] }] });
    assert.equal(r.status, 400, "combo inside a combo");
    r = await put(ids.dal, { groups: [{ name: "Side", min: 1, max: 1, options: [{ itemId: ids.other }] }] });
    assert.equal(r.status, 400, "a dish inside a combo can't become one");
    // Dishes with sizes stay out of combos, and dishes in a combo can't get sizes.
    r = await call(`/menu/items/${ids.dal}`, { method: "PATCH", token: owner, body: { variants: [{ name: "Big", price: 250 }] } });
    assert.equal(r.status, 400, "no sizes on a dish inside a combo");
    r = await call(`/menu/items/${ids.other}`, { method: "PATCH", token: owner, body: { variants: [{ name: "Big", price: 150 }] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await put(ids.thali, { groups: [...thali().groups, { name: "Extra", min: 0, max: 1, options: [{ itemId: ids.other }] }] });
    assert.equal(r.status, 400, "a dish with sizes in a combo");
    // A combo can't get sizes.
    r = await call(`/menu/items/${ids.thali}`, { method: "PATCH", token: owner, body: { variants: [{ name: "Big", price: 400 }] } });
    assert.equal(r.status, 400, "no sizes on a combo");
  });

  it("the menu shows the groups in order", async () => {
    const t = await menuItem(ids.thali);
    assert.equal(t.is_combo, true);
    assert.equal(t.is_available, true);
    assert.deepEqual(t.combo_groups.map((g: any) => [g.name, g.min, g.max, g.options.length]), [["Curry", 1, 1, 2], ["Breads", 2, 2, 2], ["Dessert", 1, 1, 1]]);
    assert.equal(Number(t.combo_groups[0].options[1].extra_price), 40);
    for (const g of t.combo_groups) groupIds[g.name] = g.id;
  });

  it("prices the choices on the server and stores what was picked", async () => {
    let r = await order([{ itemId: ids.thali, qty: 1, combo: [{ groupId: groupIds.Curry, itemIds: [ids.dal] }] }]);
    assert.equal(r.status, 400, "breads not chosen");
    assert.match(r.body.error ?? r.body.message ?? JSON.stringify(r.body), /Breads/);
    r = await order([{ itemId: ids.thali, qty: 1, combo: [{ groupId: groupIds.Curry, itemIds: [ids.naan] }, { groupId: groupIds.Breads, itemIds: [ids.naan, ids.roti] }] }]);
    assert.equal(r.status, 400, "a dish from another group");
    r = await order([{ itemId: ids.dal, qty: 1, combo: [{ groupId: groupIds.Curry, itemIds: [ids.dal] }] }]);
    assert.equal(r.status, 400, "choices on a normal dish");

    // The fixed dessert is filled in by the server.
    r = await order([{
      itemId: ids.thali, qty: 2,
      combo: [{ groupId: groupIds.Curry, itemIds: [ids.chicken] }, { groupId: groupIds.Breads, itemIds: [ids.naan, ids.roti] }],
    }]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const line = r.body.order.items[0];
    assert.equal(Number(line.unit_price), 339, "299 + 40 for the chicken");
    assert.equal(line.food_type, "non_veg", "non-veg because chicken was picked");
    assert.deepEqual(line.combo.map((p: any) => [p.group, p.name]), [["Curry", "Test chicken"], ["Breads", "Test naan"], ["Breads", "Test roti"], ["Dessert", "Test sweet"]]);
    assert.equal(Number(r.body.order.subtotal), 678);
  });

  it("a sold-out dish blocks its choice, and the combo when a group can't be filled", async () => {
    await setStock(ids.chicken, false);
    assert.equal((await menuItem(ids.thali)).is_available, true, "dal is still there");
    const r = await order([{ itemId: ids.thali, qty: 1, combo: [{ groupId: groupIds.Curry, itemIds: [ids.chicken] }, { groupId: groupIds.Breads, itemIds: [ids.naan, ids.roti] }] }]);
    assert.equal(r.status, 409);
    await setStock(ids.roti, false);
    assert.equal((await menuItem(ids.thali)).is_available, false, "only one bread left for a choose-2 group");
    await setStock(ids.chicken, true);
    await setStock(ids.roti, true);
  });

  it("clearing the groups makes it a normal dish again", async () => {
    const r = await call(`/menu/items/${ids.thali}/combo`, { method: "PUT", token: owner, body: { groups: [] } });
    assert.equal(r.status, 200);
    const t = await menuItem(ids.thali);
    assert.equal(t.is_combo, false);
    assert.deepEqual(t.combo_groups, []);
  });
});
