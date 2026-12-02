// Time-based menus (serving hours per category, outlet time zone) and channel prices (takeaway / delivery).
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
const orderIds: string[] = [];

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

/** "HH:MM" in the outlet's time zone (Asia/Kolkata), shifted by some minutes. */
function istTime(offsetMinutes: number) {
  const d = new Date(Date.now() + offsetMinutes * 60_000);
  return d.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
}

const order = (type: string, items: object[], tableId?: string) =>
  call("/orders", { method: "POST", token: owner, body: { outletId, type, tableId, items } }).then((r) => {
    if (r.body?.order?.id) orderIds.push(r.body.order.id);
    return r;
  });

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } });
  owner = login.body.token;
  tenantId = login.body.user.tenantId;
  outletId = (await call("/outlets", { token: owner })).body.outlets.find((o: any) => o.code === "BLR-IND").id;
});

after(async () => {
  for (const id of orderIds) await call(`/orders/${id}/cancel`, { method: "POST", token: owner, body: { reason: "test cleanup" } });
  if (categoryId) await withContext({ tenantId, isSuperAdmin: false }, (tx) => tx.query("delete from menu_categories where id = $1", [categoryId]));
  server.close();
  await pool.end();
});

describe("time-based menus and channel prices", () => {
  let dish = "";
  let sized = { id: "", half: "", full: "" };

  it("a category can be limited to serving hours; both times are required together", async () => {
    // A two-hour window that starts two hours from now: not being served right now.
    const created = await call("/menu/categories", {
      method: "POST", token: owner,
      body: { name: `Test Breakfast ${Date.now()}`, availableFrom: istTime(120), availableTo: istTime(240) },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    categoryId = created.body.category.id;

    assert.equal((await call(`/menu/categories/${categoryId}`, { method: "PATCH", token: owner, body: { availableFrom: "07:00" } })).status, 400);
    assert.equal((await call(`/menu/categories/${categoryId}`, { method: "PATCH", token: owner, body: { availableFrom: "07:00", availableTo: "07:00" } })).status, 400);

    const d = await call("/menu/items", {
      method: "POST", token: owner,
      body: { categoryId, name: "Test Dosa", price: 200, channelPrices: { takeaway: 230, delivery: 250 } },
    });
    assert.equal(d.status, 201, JSON.stringify(d.body));
    dish = d.body.item.id;

    const s = await call("/menu/items", {
      method: "POST", token: owner,
      body: {
        categoryId, name: "Test Thali", price: 0,
        variants: [{ name: "Half", price: 100, channelPrices: { takeaway: 110 } }, { name: "Full", price: 180, channelPrices: { delivery: 200 } }],
      },
    });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    const menu = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories;
    const thali = menu.find((c: any) => c.id === categoryId).items.find((i: any) => i.name === "Test Thali");
    sized = { id: thali.id, half: thali.variants.find((v: any) => v.name === "Half").id, full: thali.variants.find((v: any) => v.name === "Full").id };
  });

  it("outside its hours the category can't be ordered and is hidden from guests", async () => {
    const menu = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories;
    assert.equal(menu.find((c: any) => c.id === categoryId).open_now, false);

    const r = await order("takeaway", [{ itemId: dish, qty: 1 }]);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /not being served right now \(served \d\d:\d\d–\d\d:\d\d\)/);

    const qr = (await call(`/tables?outletId=${outletId}`, { token: owner })).body.tables.at(-1).qr_token;
    const guest = await call(`/public/t/${qr}`);
    assert.ok(!guest.body.menu.some((c: any) => c.id === categoryId), "hidden on the QR menu");
  });

  it("inside its hours (including a window that runs past midnight) it can be ordered", async () => {
    // From one hour ago to one hour ahead; if that crosses midnight the window wraps, which is supported.
    await call(`/menu/categories/${categoryId}`, { method: "PATCH", token: owner, body: { availableFrom: istTime(-60), availableTo: istTime(60) } });
    const menu = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories;
    assert.equal(menu.find((c: any) => c.id === categoryId).open_now, true);

    // Not on any of today's weekdays except… none: switching days off for today closes it again.
    const todayIso = ((new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" })).getDay() + 6) % 7) + 1;
    const otherDays = [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== todayIso);
    await call(`/menu/categories/${categoryId}`, { method: "PATCH", token: owner, body: { availableDays: otherDays } });
    assert.equal((await order("takeaway", [{ itemId: dish, qty: 1 }])).status, 409, "not served on this weekday");
    await call(`/menu/categories/${categoryId}`, { method: "PATCH", token: owner, body: { availableDays: null } });
  });

  it("orders use the price for their type: dine-in normal, takeaway and delivery their own", async () => {
    const tables = (await call(`/orders/floor?outletId=${outletId}`, { token: owner })).body.tables.filter((t: any) => !t.order_id);
    const dine = await order("dine_in", [{ itemId: dish, qty: 1 }, { itemId: sized.id, variantId: sized.half, qty: 1 }], tables.at(-1).id);
    const take = await order("takeaway", [{ itemId: dish, qty: 1 }, { itemId: sized.id, variantId: sized.half, qty: 1 }, { itemId: sized.id, variantId: sized.full, qty: 1 }]);
    const deliv = await order("delivery", [{ itemId: dish, qty: 1 }, { itemId: sized.id, variantId: sized.full, qty: 1 }]);
    for (const r of [dine, take, deliv]) assert.equal(r.status, 201, JSON.stringify(r.body));

    const price = (o: any, name: string, variant: string | null = null) =>
      Number(o.items.find((i: any) => i.name === name && i.variant_name === variant).unit_price);
    assert.equal(price(dine.body.order, "Test Dosa"), 200);
    assert.equal(price(dine.body.order, "Test Thali", "Half"), 100);
    assert.equal(price(take.body.order, "Test Dosa"), 230);
    assert.equal(price(take.body.order, "Test Thali", "Half"), 110);
    assert.equal(price(take.body.order, "Test Thali", "Full"), 180, "no takeaway price set for Full: normal price");
    assert.equal(price(deliv.body.order, "Test Dosa"), 250);
    assert.equal(price(deliv.body.order, "Test Thali", "Full"), 200);

    // Items added later to a takeaway order are still priced for takeaway.
    const more = await call(`/orders/${take.body.order.id}/items`, { method: "POST", token: owner, body: { items: [{ itemId: dish, qty: 1 }] } });
    assert.equal(more.body.order.items.filter((i: any) => i.name === "Test Dosa").every((i: any) => Number(i.unit_price) === 230), true);
  });

  it("clearing a channel price returns the dish to its normal price", async () => {
    await call(`/menu/items/${dish}`, { method: "PATCH", token: owner, body: { channelPrices: { takeaway: null, delivery: 250 } } });
    const r = await order("takeaway", [{ itemId: dish, qty: 1 }]);
    assert.equal(Number(r.body.order.items[0].unit_price), 200);
  });
});
