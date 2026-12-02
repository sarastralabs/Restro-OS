// Dish photos (upload, public serving, checks) and allergen / diet tags / spice level.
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

// 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* binary */ }
  return { status: res.status, body, headers: res.headers };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } });
  owner = login.body.token;
  tenantId = login.body.user.tenantId;
  outletId = (await call("/outlets", { token: owner })).body.outlets.find((o: any) => o.code === "BLR-IND").id;
  categoryId = (await call("/menu/categories", { method: "POST", token: owner, body: { name: `Test Photos ${Date.now()}` } })).body.category.id;
});

after(async () => {
  if (categoryId) await withContext({ tenantId, isSuperAdmin: false }, (tx) => tx.query("delete from menu_categories where id = $1", [categoryId]));
  server.close();
  await pool.end();
});

describe("dish photos and allergens", () => {
  let itemId = "";

  it("allergens, diet tags and spice level are saved and checked", async () => {
    const bad = await call("/menu/items", { method: "POST", token: owner, body: { categoryId, name: "Bad", price: 10, allergens: ["chocolate"] } });
    assert.equal(bad.status, 400, "unknown allergen");
    const r = await call("/menu/items", {
      method: "POST", token: owner,
      body: { categoryId, name: "Test Kaju Curry", price: 300, allergens: ["nuts", "dairy", "nuts"], dietTags: ["jain", "chefs_special"], spiceLevel: 2 },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    itemId = r.body.item.id;
    const dish = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories.find((c: any) => c.id === categoryId).items[0];
    assert.deepEqual([...dish.allergens].sort(), ["dairy", "nuts"], "duplicates removed");
    assert.deepEqual([...dish.diet_tags].sort(), ["chefs_special", "jain"]);
    assert.equal(dish.spice_level, 2);
    assert.equal(dish.photo_url, null);

    await call(`/menu/items/${itemId}`, { method: "PATCH", token: owner, body: { allergens: [], spiceLevel: 0 } });
    const after = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories.find((c: any) => c.id === categoryId).items[0];
    assert.deepEqual(after.allergens, []);
    assert.deepEqual([...after.diet_tags].sort(), ["chefs_special", "jain"], "tags not sent = unchanged");
  });

  it("photos: real images only, served publicly with a versioned URL, removable", async () => {
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>").toString("base64");
    assert.equal((await call(`/menu/items/${itemId}/photo`, { method: "PUT", token: owner, body: { imageBase64: svg } })).status, 400, "SVG refused");
    const big = Buffer.concat([Buffer.from(PNG, "base64"), Buffer.alloc(610_000)]).toString("base64");
    assert.equal((await call(`/menu/items/${itemId}/photo`, { method: "PUT", token: owner, body: { imageBase64: big } })).status, 400, "over 600 KB");

    const up = await call(`/menu/items/${itemId}/photo`, { method: "PUT", token: owner, body: { imageBase64: `data:image/png;base64,${PNG}` } });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.match(up.body.photoUrl, new RegExp(`^/public/menu-photos/${itemId}\\?v=\\d+$`));

    const img = await call(up.body.photoUrl);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/png");
    assert.match(img.headers.get("cache-control") ?? "", /immutable/);

    const dish = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories.find((c: any) => c.id === categoryId).items[0];
    assert.equal(dish.photo_url, up.body.photoUrl);

    const qr = (await call(`/tables?outletId=${outletId}`, { token: owner })).body.tables.at(-1).qr_token;
    const guest = (await call(`/public/t/${qr}`)).body.menu.find((c: any) => c.id === categoryId).items[0];
    assert.equal(guest.photo_url, up.body.photoUrl, "guests see the photo and tags");
    assert.ok(guest.diet_tags.includes("jain"));

    const waiter = await call("/auth/pin-login", { method: "POST", body: { staffCode: "881001", pin: "1111", device: "mobile" } });
    assert.equal((await call(`/menu/items/${itemId}/photo`, { method: "PUT", token: waiter.body.token, body: { imageBase64: PNG } })).status, 403);

    assert.equal((await call(`/menu/items/${itemId}/photo`, { method: "DELETE", token: owner })).status, 200);
    assert.equal((await call(up.body.photoUrl)).status, 404);
  });
});
