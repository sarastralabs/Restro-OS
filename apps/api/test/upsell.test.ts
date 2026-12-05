// Upsell suggestions: owner sets "goes well with" per dish and per category, the menu returns them,
// orders record which lines came from a suggestion, and the report counts them.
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

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } });
  owner = login.body.token;
  tenantId = login.body.user.tenantId;
  outletId = (await call("/outlets", { token: owner })).body.outlets.find((o: any) => o.code === "BLR-IND").id;
  categoryId = (await call("/menu/categories", { method: "POST", token: owner, body: { name: `Test Upsell ${Date.now()}` } })).body.category.id;
  for (const [key, price] of [["curry", 300], ["naan", 60], ["roti", 40], ["drink", 80], ["dessert", 120], ["gone", 50]] as const) {
    const r = await call("/menu/items", { method: "POST", token: owner, body: { categoryId, name: `Test ${key}`, price } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    ids[key] = r.body.item.id;
  }
});

after(async () => {
  await withContext({ tenantId, isSuperAdmin: false }, async (tx) => {
    // Test orders first (their lines point at the test dishes), then the dishes.
    await tx.query(
      `delete from orders where id in (select order_id from order_items where item_id = any($1::uuid[]))`,
      [Object.values(ids)],
    );
    if (categoryId) await tx.query("delete from menu_categories where id = $1", [categoryId]);
  });
  server.close();
  await pool.end();
});

describe("upsell suggestions", () => {
  it("checks the dishes and the limit", async () => {
    const missing = await call(`/menu/items/${ids.curry}/suggestions`, { method: "PUT", token: owner, body: { itemIds: ["00000000-0000-4000-8000-000000000000"] } });
    assert.equal(missing.status, 400, "unknown dish");
    const tooMany = await call(`/menu/items/${ids.curry}/suggestions`, { method: "PUT", token: owner, body: { itemIds: Array(7).fill(ids.naan) } });
    assert.equal(tooMany.status, 400, "more than 6");
  });

  it("dish suggestions come first, then the category's, without the dish itself", async () => {
    let r = await call(`/menu/items/${ids.curry}/suggestions`, { method: "PUT", token: owner, body: { itemIds: [ids.naan, ids.roti, ids.curry] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await call(`/menu/categories/${categoryId}/suggestions`, { method: "PUT", token: owner, body: { itemIds: [ids.drink, ids.naan, ids.dessert] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));

    const curry = await menuItem(ids.curry);
    assert.deepEqual(curry.suggest_ids, [ids.naan, ids.roti], "a dish never suggests itself");
    assert.deepEqual(curry.suggestions, [ids.naan, ids.roti, ids.drink, ids.dessert], "own order kept, duplicates removed");
    // A dish in the category gets the category's list, minus itself.
    const naan = await menuItem(ids.naan);
    assert.deepEqual(naan.suggestions, [ids.drink, ids.dessert]);
  });

  it("shows at most 4 and drops deleted dishes", async () => {
    await call(`/menu/items/${ids.curry}/suggestions`, { method: "PUT", token: owner, body: { itemIds: [ids.naan, ids.roti, ids.gone] } });
    assert.equal((await menuItem(ids.curry)).suggestions.length, 4);
    await withContext({ tenantId, isSuperAdmin: false }, (tx) => tx.query("delete from menu_items where id = $1", [ids.gone]));
    const curry = await menuItem(ids.curry);
    assert.ok(!curry.suggest_ids.includes(ids.gone) && !curry.suggestions.includes(ids.gone), "removed with the dish");
    delete ids.gone;
  });

  it("clearing a list removes it", async () => {
    await call(`/menu/categories/${categoryId}/suggestions`, { method: "PUT", token: owner, body: { itemIds: [] } });
    assert.deepEqual((await menuItem(ids.curry)).suggestions, [ids.naan, ids.roti]);
    await call(`/menu/categories/${categoryId}/suggestions`, { method: "PUT", token: owner, body: { itemIds: [ids.drink] } });
  });

  it("records upsell lines on orders and counts them in the report once paid", async () => {
    // Sales count on the business day, which can be an earlier date if the outlet's day was never closed.
    const open = (await call(`/day/current?outletId=${outletId}`, { token: owner })).body.day as { day: string } | null;
    const day = open?.day ?? new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const before = (await call(`/reports/summary?outletId=${outletId}&from=${day}&to=${day}`, { token: owner })).body.upsell;

    const created = await call("/orders", {
      method: "POST", token: owner,
      body: {
        outletId, type: "takeaway", customerName: "Upsell test",
        items: [
          { itemId: ids.curry, qty: 1 },
          { itemId: ids.naan, qty: 2, upsellOf: ids.curry },
          // Pointing at itself is ignored.
          { itemId: ids.drink, qty: 1, upsellOf: ids.drink },
        ],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const order = created.body.order;
    const { rows } = await withContext({ tenantId, isSuperAdmin: false }, (tx) =>
      tx.query("select item_id, upsell_of from order_items where order_id = $1", [order.id]));
    const byItem = new Map(rows.map((r: any) => [r.item_id, r.upsell_of]));
    assert.equal(byItem.get(ids.naan), ids.curry);
    assert.equal(byItem.get(ids.curry), null);
    assert.equal(byItem.get(ids.drink), null);

    const billed = await call(`/orders/${order.id}/bill`, { method: "POST", token: owner });
    assert.equal(billed.status, 200, JSON.stringify(billed.body));
    const paid = await call(`/orders/${order.id}/payments`, { method: "POST", token: owner, body: { method: "cash", amount: Number(billed.body.order.total) } });
    assert.ok(paid.status < 300, JSON.stringify(paid.body));
    assert.equal(paid.body.order.status, "paid");

    const after = (await call(`/reports/summary?outletId=${outletId}&from=${day}&to=${day}`, { token: owner })).body.upsell;
    assert.equal(after.qty - before.qty, 2);
    assert.equal(after.orders - before.orders, 1);
    assert.equal(Number(after.sales) - Number(before.sales), 120);
    assert.ok(after.top.some((t: any) => t.name === "Test naan" && t.suggested_with === "Test curry"));
  });

  it("bad upsellOf is refused", async () => {
    const r = await call("/orders", { method: "POST", token: owner, body: { outletId, type: "takeaway", items: [{ itemId: ids.naan, qty: 1, upsellOf: "nope" }] } });
    assert.equal(r.status, 400);
  });
});
