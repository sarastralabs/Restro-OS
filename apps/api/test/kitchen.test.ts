// Kitchen screen: optional per outlet. With it on, cooks sign in on the desktop app with the outlet's kitchen PIN and
// mark dishes Cooking / Ready; without it, orders still go to the kitchen and floor staff just mark them Served.
// Needs a migrated + seeded database (Indiranagar: kitchen screen on, kitchen PIN 7777; Koramangala: off).
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { newSetupCode, sha256 } from "../src/lib/devices.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let admin = "";
let owner = "";
let tenantId = "";
let ind = "";
let kor = "";
let menu: any[] = [];
const deviceIds: string[] = [];

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

/** An activated desktop computer for the outlet (as if installed from "Download for <outlet>"). */
async function computer(outletId: string) {
  const code = newSetupCode();
  const row = await withContext({ tenantId, isSuperAdmin: false }, async (tx) =>
    (await tx.query(
      `insert into desktop_devices (tenant_id, outlet_id, setup_code_hash, setup_expires_at) values ($1, $2, $3, now() + interval '7 days') returning id`,
      [tenantId, outletId, sha256(code)],
    )).rows[0],
  );
  deviceIds.push(row.id);
  return (await call("/devices/activate", { method: "POST", body: { code } })).body.deviceToken as string;
}

const pin = (p: string, deviceToken: string) =>
  call("/auth/pin-login", { method: "POST", body: { tenantSlug: "sg883456", outletCode: "BLR-IND", pin: p, device: "desktop", deviceToken } });
const setScreen = (outletId: string, on: boolean) => call(`/outlets/${outletId}`, { method: "PATCH", token: owner, body: { kitchenScreen: on } });
const setKitchenPin = (p: string) => call(`/outlets/${ind}/kitchen-pin`, { method: "PUT", token: owner, body: { pin: p } });
const item = (name: string) => menu.find((i) => i.name === name);

async function freeTable(outletId: string) {
  const floor = await call(`/orders/floor?outletId=${outletId}`, { token: owner });
  return floor.body.tables.find((t: any) => !t.order_id);
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await call("/auth/platform/login", { method: "POST", body: { email: process.env.SEED_SUPERADMIN_EMAIL, password: process.env.SEED_SUPERADMIN_PASSWORD } })).body.token;
  const o = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } });
  owner = o.body.token;
  tenantId = o.body.user.tenantId;
  const outlets = (await call("/outlets", { token: owner })).body.outlets;
  ind = outlets.find((x: any) => x.code === "BLR-IND").id;
  kor = outlets.find((x: any) => x.code === "BLR-KOR").id;
  menu = (await call(`/menu?outletId=${ind}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
});

after(async () => {
  // Put the demo back the way the seed left it.
  await call(`/admin/tenants/${tenantId}/overrides`, { method: "PUT", token: admin, body: { features: { kitchen_display: true } } });
  await setScreen(ind, true);
  await setScreen(kor, false);
  await setKitchenPin("7777");
  await withContext({ tenantId, isSuperAdmin: false }, (tx) => tx.query("delete from desktop_devices where id = any($1::uuid[])", [deviceIds]));
  server.close();
  await pool.end();
});

describe("kitchen screen", () => {
  it("the kitchen PIN opens the Kitchen screen on that outlet's computer only", async () => {
    const outlets = (await call("/outlets", { token: owner })).body.outlets;
    const indRow = outlets.find((o: any) => o.id === ind);
    assert.equal(indRow.kitchen_screen, true);
    assert.equal(indRow.has_kitchen_pin, true);
    assert.equal(outlets.find((o: any) => o.id === kor).kitchen_screen, false);

    const k = await pin("7777", await computer(ind));
    assert.equal(k.status, 200, JSON.stringify(k.body));
    assert.equal(k.body.user.role, "kitchen");
    assert.deepEqual(k.body.user.outletIds, [ind]);
    assert.equal((await call(`/kds?outletId=${ind}`, { token: k.body.token })).status, 200);
    assert.equal((await call("/orders", { method: "POST", token: k.body.token, body: { outletId: ind, type: "takeaway" } })).status, 403, "cooks don't take orders");

    assert.equal((await pin("7777", await computer(kor))).status, 401, "not on another outlet's computer");
    // The kitchen account is not a staff member.
    assert.ok(!(await call("/users", { token: owner })).body.users.some((u: any) => /Kitchen$/.test(u.name)));
  });

  it("with a kitchen screen: In kitchen → Cooking → Ready (cooks) → Served (floor) → paid frees the table", async () => {
    const cook = (await pin("7777", await computer(ind))).body.token;
    const table = await freeTable(ind);
    const created = await call("/orders", {
      method: "POST", token: owner,
      body: { outletId: ind, type: "dine_in", tableId: table.id, items: [{ itemId: item("Dal Makhani").id, qty: 1 }, { itemId: item("Butter Naan").id, qty: 2 }] },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const order = created.body.order;
    assert.ok(order.items.every((i: any) => i.status === "new" && i.kot_no), "straight to the kitchen");

    const [dal, naan] = order.items;
    assert.equal((await call(`/kds/items/${dal.id}`, { method: "PATCH", token: cook, body: { status: "preparing" } })).status, 200);
    assert.equal((await call(`/kds/kots/${naan.kot_id}/bump`, { method: "POST", token: cook })).status, 200);
    assert.equal((await call(`/kds/items/${naan.id}`, { method: "PATCH", token: cook, body: { status: "served" } })).status, 403, "serving is the floor's job");

    let row = (await call(`/orders/floor?outletId=${ind}`, { token: owner })).body.tables.find((t: any) => t.id === table.id);
    assert.equal(row.kitchen_items, 1, "dal is cooking");
    assert.equal(row.ready_items, 1, "naan is ready");
    assert.equal((await call(`/orders/floor?outletId=${ind}`, { token: owner })).body.outlet.kitchen_screen, true);

    assert.equal(row.cooking_items, 1);
    assert.equal((await call(`/kds/items/${dal.id}`, { method: "PATCH", token: owner, body: { status: "served" } })).status, 409, "still cooking");

    // "Serve all ready" takes only what the kitchen has finished.
    const served = await call(`/orders/${order.id}/served`, { method: "POST", token: owner });
    assert.equal(served.status, 200, JSON.stringify(served.body));
    assert.equal(served.body.order.kitchen_screen, true);
    assert.deepEqual(served.body.order.items.map((i: any) => i.status).sort(), ["preparing", "served"]);
    assert.equal((await call(`/kds/items/${dal.id}`, { method: "PATCH", token: cook, body: { status: "ready" } })).status, 200);
    assert.equal((await call(`/orders/${order.id}/served`, { method: "POST", token: owner })).status, 200);
    row = (await call(`/orders/floor?outletId=${ind}`, { token: owner })).body.tables.find((t: any) => t.id === table.id);
    assert.equal(row.served_items, 2);
    assert.equal(row.kitchen_items + row.ready_items, 0);

    const billed = await call(`/orders/${order.id}/bill`, { method: "POST", token: owner });
    assert.equal(billed.status, 200);
    const paid = await call(`/orders/${order.id}/payments`, { method: "POST", token: owner, body: { method: "cash", amount: Number(billed.body.order.total) } });
    assert.equal(paid.body.order.status, "paid");
    assert.ok(!(await call(`/orders/floor?outletId=${ind}`, { token: owner })).body.tables.find((t: any) => t.id === table.id).order_id, "table is free");
  });

  it("without a kitchen screen, orders still go to the kitchen and floor staff mark them served", async () => {
    assert.equal((await call(`/kds?outletId=${kor}`, { token: owner })).status, 409);
    const table = await freeTable(kor);
    const korMenu = (await call(`/menu?outletId=${kor}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
    const created = await call("/orders", {
      method: "POST", token: owner,
      body: { outletId: kor, type: "dine_in", tableId: table.id, items: [{ itemId: korMenu.find((i: any) => i.name === "Dal Makhani").id, qty: 1 }] },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const [line] = created.body.order.items;
    assert.equal(line.status, "new");
    assert.ok(line.kot_no, "a kitchen ticket is still printed / sent");
    assert.equal((await call(`/kds/items/${line.id}`, { method: "PATCH", token: owner, body: { status: "preparing" } })).status, 409, "no cooking step");
    assert.equal((await call(`/kds/kots/${line.kot_id}/bump`, { method: "POST", token: owner })).status, 409);
    assert.equal((await call(`/kds/items/${line.id}`, { method: "PATCH", token: owner, body: { status: "served" } })).status, 200);
    await call(`/orders/${created.body.order.id}/cancel`, { method: "POST", token: owner, body: { reason: "test" } });
  });

  it("switching the kitchen screen off stops the kitchen PIN", async () => {
    const device = await computer(ind);
    try {
      assert.equal((await setScreen(ind, false)).status, 200);
      const blocked = await pin("7777", device);
      assert.equal(blocked.status, 403);
      assert.match(blocked.body.error, /kitchen screen is switched off/);
      assert.equal((await call(`/kds?outletId=${ind}`, { token: owner })).status, 409);
      assert.equal((await call(`/orders/floor?outletId=${ind}`, { token: owner })).body.outlet.kitchen_screen, false);
    } finally {
      await setScreen(ind, true);
    }
    assert.equal((await pin("7777", device)).status, 200, "works again once switched back on");
  });

  it("the kitchen PIN must differ from the counter PIN and staff PINs", async () => {
    assert.equal((await setKitchenPin("5555")).status, 400, "same as the counter PIN");
    assert.equal((await setKitchenPin("1111")).status, 409, "a waiter's PIN");
    assert.equal((await setKitchenPin("7778")).status, 200);
    const device = await computer(ind);
    assert.equal((await pin("7777", device)).status, 401, "old kitchen PIN stops working");
    assert.equal((await pin("7778", device)).status, 200);
    assert.equal((await pin("5555", device)).body.user.role, "cashier", "the counter PIN still opens the Counter");
    assert.equal((await call(`/outlets/${ind}/counter-pin`, { method: "PUT", token: owner, body: { pin: "7778" } })).status, 400, "counter PIN can't take the kitchen PIN");
    assert.equal((await setKitchenPin("7777")).status, 200);
  });

  it("the kitchen screen needs the Kitchen display feature in the plan", async () => {
    await call(`/admin/tenants/${tenantId}/overrides`, { method: "PUT", token: admin, body: { features: { kitchen_display: false } } });
    try {
      assert.equal((await setScreen(kor, true)).status, 403);
      assert.equal((await setKitchenPin("7779")).status, 403);
      assert.equal((await pin("7777", await computer(ind))).status, 403, "kitchen PIN is blocked");
      assert.equal((await call(`/orders/floor?outletId=${ind}`, { token: owner })).body.outlet.kitchen_screen, false);
    } finally {
      await call(`/admin/tenants/${tenantId}/overrides`, { method: "PUT", token: admin, body: { features: { kitchen_display: true } } });
    }
  });
});
