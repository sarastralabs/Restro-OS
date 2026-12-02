// End-to-end order flow: waiter order -> KOTs per station -> kitchen -> bill (GST) -> payment,
// and guest QR ordering straight to the kitchen. Needs a migrated + seeded database.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool } from "../src/db.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let outletId = "";
let menu: any[] = [];

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } });
  owner = login.body.token;
  outletId = (await call("/outlets", { token: owner })).body.outlets.find((o: any) => o.code === "BLR-IND").id;
  menu = (await call(`/menu?outletId=${outletId}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
});

after(async () => {
  server.close();
  await pool.end();
});

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

const item = (name: string) => menu.find((i) => i.name === name);

async function freeTables() {
  const floor = await call(`/orders/floor?outletId=${outletId}`, { token: owner });
  return floor.body.tables.filter((t: any) => !t.order_id);
}

describe("order flow", () => {
  it("prices on the server, splits KOTs by station, computes GST and service charge", async () => {
    const [table] = await freeTables();
    const butterChicken = item("Butter Chicken");
    const full = butterChicken.variants.find((v: any) => v.name === "Full");
    const extraButter = butterChicken.addons[0];
    const naan = item("Butter Naan");

    const created = await call("/orders", {
      method: "POST", token: owner,
      body: {
        outletId, type: "dine_in", tableId: table.id, guests: 2,
        items: [
          { itemId: butterChicken.id, variantId: full.id, addonIds: [extraButter.id], qty: 1 },
          { itemId: naan.id, qty: 2, notes: "well done" },
        ],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const order = created.body.order;
    // 380 + 30 + 2 x 60 = 530; GST 5% = 26.50; service charge 5% = 26.50; 583.00
    assert.equal(Number(order.subtotal), 530);
    assert.equal(Number(order.tax_total), 26.5);
    assert.equal(Number(order.service_charge), 26.5);
    assert.equal(Number(order.total), 583);
    const kotStations = new Set(order.items.map((i: any) => i.station));
    assert.deepEqual([...kotStations].sort(), ["kitchen", "tandoor"]);
    assert.ok(order.items.every((i: any) => i.kot_no));

    // A second order on the same table is refused.
    const dup = await call("/orders", { method: "POST", token: owner, body: { outletId, type: "dine_in", tableId: table.id } });
    assert.equal(dup.status, 409);

    // Indiranagar has a kitchen screen: food goes out only once the kitchen marks it ready.
    assert.equal((await call(`/kds/items/${order.items[0].id}`, { method: "PATCH", token: owner, body: { status: "served" } })).status, 409, "not ready yet");
    for (const kotId of new Set<string>(order.items.map((i: any) => i.kot_id))) {
      assert.equal((await call(`/kds/kots/${kotId}/bump`, { method: "POST", token: owner })).status, 200);
    }
    for (const i of order.items) {
      assert.equal((await call(`/kds/items/${i.id}`, { method: "PATCH", token: owner, body: { status: "served" } })).status, 200);
    }

    // 10% discount, bill, then split payment: UPI 300 + cash 300 (change returned).
    await call(`/orders/${order.id}/discount`, { method: "POST", token: owner, body: { pct: 10, reason: "regular" } });
    const billed = await call(`/orders/${order.id}/bill`, { method: "POST", token: owner });
    assert.equal(billed.status, 200);
    // 530 - 53 = 477; GST 23.85; service 23.85; 524.70 -> 525
    assert.equal(Number(billed.body.order.total), 525);
    assert.match(billed.body.order.invoice_no, /^BLR-IND\/\d{6}\/\d{4}$/);

    const addAfterBill = await call(`/orders/${order.id}/items`, { method: "POST", token: owner, body: { items: [{ itemId: naan.id, qty: 1 }] } });
    assert.equal(addAfterBill.status, 409);

    const p1 = await call(`/orders/${order.id}/payments`, { method: "POST", token: owner, body: { method: "upi", amount: 300, reference: "UPI123" } });
    assert.equal(p1.body.order.status, "billed");
    const p2 = await call(`/orders/${order.id}/payments`, { method: "POST", token: owner, body: { method: "cash", amount: 300 } });
    assert.equal(p2.body.order.status, "paid");
    assert.equal(p2.body.change, 75);
    assert.ok((await freeTables()).some((t: any) => t.id === table.id), "table is free again");
  });

  it("a guest QR order goes straight to the kitchen", async () => {
    const tables = await freeTables();
    const table = tables[tables.length - 1];
    const guestMenu = await call(`/public/t/${table.qr_token}`);
    assert.equal(guestMenu.status, 200);
    assert.equal(guestMenu.body.info.table_name, table.name);
    assert.equal(guestMenu.body.order, null);

    const lime = item("Fresh Lime Soda");
    const placed = await call(`/public/t/${table.qr_token}/orders`, {
      method: "POST", body: { items: [{ itemId: lime.id, variantId: lime.variants[0].id, qty: 2 }], guestName: "Priya" },
    });
    assert.equal(placed.status, 201, JSON.stringify(placed.body));

    const view = await call(`/public/t/${table.qr_token}`);
    assert.equal(view.body.order.items[0].status, "new", "in the kitchen, no approval step");
    assert.ok(Number(view.body.order.total) > 0, "on the bill straight away");

    await call(`/public/t/${table.qr_token}/requests`, { method: "POST", body: { type: "call_waiter" } });
    const floor = await call(`/orders/floor?outletId=${outletId}`, { token: owner });
    assert.ok(floor.body.requests.some((r: any) => r.table_id === table.id && r.type === "call_waiter"));
    const row = floor.body.tables.find((t: any) => t.id === table.id);
    assert.equal(row.kitchen_items, 1);
    const detail = (await call(`/orders/${row.order_id}`, { token: owner })).body.order;
    assert.ok(detail.items.every((i: any) => i.status === "new" && i.kot_no && i.station === "bar"), "on a bar ticket");
    assert.equal((await call(`/orders/${row.order_id}/approve`, { method: "POST", token: owner })).status, 404, "no approval step any more");

    // Clean up so the test can run again.
    const cancel = await call(`/orders/${row.order_id}/cancel`, { method: "POST", token: owner, body: { reason: "test cleanup" } });
    assert.equal(cancel.status, 200);
  });

  it("guests and other tenants cannot reach orders they do not own", async () => {
    const bad = await call("/public/t/000000000000000000000000");
    assert.equal(bad.status, 404);

    const urban = await call("/auth/login", { method: "POST", body: { email: "owner@urbanbites.test", password: "Owner!2026", tenantSlug: "ub894210" } });
    const floor = await call(`/orders/floor?outletId=${outletId}`, { token: urban.body.token });
    assert.equal(floor.status, 403);
    const menuOther = await call(`/menu?outletId=${outletId}`, { token: urban.body.token });
    assert.equal(menuOther.status, 403);
    const urbanMenu = await call("/menu", { token: urban.body.token });
    assert.equal(urbanMenu.body.categories.length, 0, "Spice Garden's menu is invisible to Urban Bites");
  });

  it("waiters can cancel a dish the kitchen hasn't started, not one already served", async () => {
    const waiter = await call("/auth/pin-login", { method: "POST", body: { staffCode: "881001", pin: "1111", device: "mobile" } });
    const [table] = await freeTables();
    const created = await call("/orders", {
      method: "POST", token: waiter.body.token,
      body: { outletId, type: "dine_in", tableId: table.id, items: [{ itemId: item("Dal Makhani").id, qty: 1 }, { itemId: item("Butter Naan").id, qty: 2 }] },
    });
    assert.equal(created.status, 201);
    const order = created.body.order;
    const [dal, naan] = order.items;
    const cancelNew = await call(`/orders/${order.id}/items/${naan.id}/void`, { method: "POST", token: waiter.body.token, body: { reason: "guest changed mind" } });
    assert.equal(cancelNew.status, 200, JSON.stringify(cancelNew.body));
    await call(`/kds/kots/${dal.kot_id}/bump`, { method: "POST", token: owner });
    assert.equal((await call(`/kds/items/${dal.id}`, { method: "PATCH", token: waiter.body.token, body: { status: "served" } })).status, 200);
    const voidServed = await call(`/orders/${order.id}/items/${dal.id}/void`, { method: "POST", token: waiter.body.token, body: { reason: "changed mind" } });
    assert.equal(voidServed.status, 403, "a manager must void served food");
    const cancel = await call(`/orders/${order.id}/cancel`, { method: "POST", token: owner, body: { reason: "test cleanup" } });
    assert.equal(cancel.status, 200);
  });
});
