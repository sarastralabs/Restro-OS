// Floor vs counter: table orders are taken on the Floor (waiter phones, or the Floor screen on the counter computer)
// and added to later; the Counter takes takeaway / delivery, sees the tables live, and prints the bill when asked. Needs a migrated + seeded database.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";
import { newSetupCode, sha256 } from "../src/lib/devices.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let owner = "";
let waiter = "";
let counter = "";
let tenantId = "";
let ind = "";
let menu: any[] = [];
let deviceId = "";

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

const item = (name: string) => menu.find((i) => i.name === name);
const floor = async () => (await call(`/orders/floor?outletId=${ind}`, { token: owner })).body;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const o = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } });
  owner = o.body.token;
  tenantId = o.body.user.tenantId;
  ind = (await call("/outlets", { token: owner })).body.outlets.find((x: any) => x.code === "BLR-IND").id;
  menu = (await call(`/menu?outletId=${ind}`, { token: owner })).body.categories.flatMap((c: any) => c.items);
  waiter = (await call("/auth/pin-login", { method: "POST", body: { staffCode: "881001", pin: "1111", device: "mobile" } })).body.token;

  // The Indiranagar counter computer, signed in with its counter PIN.
  const code = newSetupCode();
  deviceId = (await withContext({ tenantId, isSuperAdmin: false }, async (tx) =>
    (await tx.query(
      `insert into desktop_devices (tenant_id, outlet_id, setup_code_hash, setup_expires_at) values ($1, $2, $3, now() + interval '7 days') returning id`,
      [tenantId, ind, sha256(code)],
    )).rows[0])).id;
  const deviceToken = (await call("/devices/activate", { method: "POST", body: { code } })).body.deviceToken;
  counter = (await call("/auth/pin-login", { method: "POST", body: { tenantSlug: "sg883456", outletCode: "BLR-IND", pin: "5555", device: "desktop", deviceToken } })).body.token;
  assert.ok(waiter && counter, "waiter and counter signed in");
});

after(async () => {
  await withContext({ tenantId, isSuperAdmin: false }, (tx) => tx.query("delete from desktop_devices where id = $1", [deviceId]));
  server.close();
  await pool.end();
});

describe("floor and counter", () => {
  it("the waiter orders for a table and adds more later; the counter follows it live and handles the bill", async () => {
    const table = (await floor()).tables.find((t: any) => !t.order_id);

    // Waiter: first round straight to the kitchen.
    const created = await call("/orders", { method: "POST", token: waiter, body: { outletId: ind, type: "dine_in", tableId: table.id, items: [{ itemId: item("Dal Makhani").id, qty: 1 }] } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const order = created.body.order;
    assert.ok(order.items[0].kot_no);

    // Second round on the same table: same order, new kitchen ticket.
    const more = await call(`/orders/${order.id}/items`, { method: "POST", token: waiter, body: { items: [{ itemId: item("Butter Naan").id, qty: 2 }] } });
    assert.equal(more.status, 200);
    assert.equal(more.body.order.id, order.id);
    assert.equal(more.body.order.items.length, 2);
    // The counter computer's Floor screen can add to the table too (e.g. the waiter comes to the counter).
    const fromCounter = await call(`/orders/${order.id}/items`, { method: "POST", token: counter, body: { items: [{ itemId: item("Butter Naan").id, qty: 1 }] } });
    assert.equal(fromCounter.status, 200);
    assert.equal(fromCounter.body.order.items.length, 3);

    // The counter sees the table live, with the waiter's name.
    let row = (await call(`/orders/floor?outletId=${ind}`, { token: counter })).body.tables.find((t: any) => t.id === table.id);
    assert.equal(row.order_id, order.id);
    assert.equal(row.kitchen_items, 3);
    assert.ok(row.waiter_name);
    assert.equal(row.bill_requested, false);

    // The waiter can't print the bill; they ask the counter for it (twice is still one request).
    assert.equal((await call(`/orders/${order.id}/bill`, { method: "POST", token: waiter })).status, 403);
    const asked = await call(`/orders/${order.id}/request-bill`, { method: "POST", token: waiter });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    assert.equal(asked.body.order.bill_requested, true);
    await call(`/orders/${order.id}/request-bill`, { method: "POST", token: waiter });
    const f = await floor();
    assert.equal(f.requests.filter((r: any) => r.table_id === table.id && r.type === "bill").length, 1);
    assert.equal(f.tables.find((t: any) => t.id === table.id).bill_requested, true);

    // Counter prints the bill (answers the request) and takes payment; the table is free.
    const billed = await call(`/orders/${order.id}/bill`, { method: "POST", token: counter });
    assert.equal(billed.status, 200, JSON.stringify(billed.body));
    assert.equal(billed.body.order.bill_requested, false);
    assert.equal((await call(`/orders/${order.id}/request-bill`, { method: "POST", token: waiter })).status, 409, "already printed");
    const paid = await call(`/orders/${order.id}/payments`, { method: "POST", token: counter, body: { method: "cash", amount: Number(billed.body.order.total) } });
    assert.equal(paid.body.order.status, "paid");
    row = (await floor()).tables.find((t: any) => t.id === table.id);
    assert.equal(row.order_id, null, "table is free");
  });

  it("the counter takes takeaway orders itself", async () => {
    const r = await call("/orders", { method: "POST", token: counter, body: { outletId: ind, type: "takeaway", items: [{ itemId: item("Butter Naan").id, qty: 1 }] } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await call(`/orders/${r.body.order.id}/items`, { method: "POST", token: counter, body: { items: [{ itemId: item("Butter Naan").id, qty: 1 }] } })).status, 200);
    await call(`/orders/${r.body.order.id}/cancel`, { method: "POST", token: owner, body: { reason: "test" } });
  });

  it("an order whose dishes were all voided can be cancelled to free the table", async () => {
    const table = (await floor()).tables.find((t: any) => !t.order_id);
    const o = (await call("/orders", { method: "POST", token: waiter, body: { outletId: ind, type: "dine_in", tableId: table.id, items: [{ itemId: item("Dal Makhani").id, qty: 1 }] } })).body.order;
    await call(`/orders/${o.id}/items/${o.items[0].id}/void`, { method: "POST", token: waiter, body: { reason: "guest left" } });
    assert.equal((await call(`/orders/${o.id}/request-bill`, { method: "POST", token: waiter })).status, 409, "nothing to bill");
    assert.equal((await call(`/orders/${o.id}/cancel`, { method: "POST", token: waiter, body: { reason: "left" } })).status, 403, "manager only");
    assert.equal((await call(`/orders/${o.id}/cancel`, { method: "POST", token: owner, body: { reason: "Guests left" } })).status, 200);
    assert.equal((await floor()).tables.find((t: any) => t.id === table.id).order_id, null);
  });
});
