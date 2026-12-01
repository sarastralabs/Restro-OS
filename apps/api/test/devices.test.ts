// Desktop app computers are locked to one outlet; guests can be limited to a view-only QR menu.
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
const deviceIds: string[] = [];

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

/** Registers a pending computer for an outlet, as "Download for <outlet>" does, without needing a built installer. */
async function pendingDevice(outletId: string) {
  const code = newSetupCode();
  const row = await withContext({ tenantId, isSuperAdmin: false }, async (tx) =>
    (await tx.query(
      `insert into desktop_devices (tenant_id, outlet_id, setup_code_hash, setup_expires_at) values ($1, $2, $3, now() + interval '7 days') returning id`,
      [tenantId, outletId, sha256(code)],
    )).rows[0],
  );
  deviceIds.push(row.id);
  return code;
}

const pin = (p: string, deviceToken?: string, outletCode = "BLR-IND") =>
  call("/auth/pin-login", { method: "POST", body: { tenantSlug: "sg883456", outletCode, pin: p, device: "desktop", deviceToken } }); // outletCode is ignored: the computer decides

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
});

after(async () => {
  await call(`/admin/tenants/${tenantId}/overrides`, { method: "PUT", token: admin, body: { features: { guest_ordering: null } } });
  await withContext({ tenantId, isSuperAdmin: false }, (tx) => tx.query("delete from desktop_devices where id = any($1::uuid[])", [deviceIds]));
  server.close();
  await pool.end();
});

describe("desktop computers locked to an outlet", () => {
  it("a setup code activates once and ties the computer to its outlet", async () => {
    const code = await pendingDevice(ind);
    const act = await call("/devices/activate", { method: "POST", body: { code: code.toLowerCase().replace("-", " "), label: "Counter PC" } });
    assert.equal(act.status, 200, JSON.stringify(act.body));
    assert.equal(act.body.restaurant.slug, "sg883456");
    assert.equal(act.body.outlet.code, "BLR-IND");
    assert.ok(act.body.deviceToken.length > 30);
    assert.equal((await call("/devices/activate", { method: "POST", body: { code } })).status, 401, "one-time code");
  });

  it("only the outlet's counter PIN signs in, and only on that outlet's computer", async () => {
    const token = (await call("/devices/activate", { method: "POST", body: { code: await pendingDevice(ind) } })).body.deviceToken;
    assert.equal((await pin("5555")).status, 401, "no computer token");
    const counter = await pin("5555", token, "BLR-KOR"); // the outlet in the request is ignored
    assert.equal(counter.status, 200, JSON.stringify(counter.body));
    assert.deepEqual(counter.body.user.outletIds, [ind]);
    assert.equal(counter.body.user.role, "cashier");
    assert.equal((await pin("6666", token)).status, 401, "Koramangala counter PIN does not work on an Indiranagar computer");
    assert.equal((await pin("2222", token)).status, 401, "kitchen staff PIN is not a counter PIN");
    assert.equal((await pin("3333", token)).status, 401, "a cashier's own staff PIN is not a counter PIN");

    const korToken = (await call("/devices/activate", { method: "POST", body: { code: await pendingDevice(kor) } })).body.deviceToken;
    assert.equal((await pin("6666", korToken)).status, 200);
  });

  it("the owner sets each outlet's counter PIN on the web", async () => {
    const token = (await call("/devices/activate", { method: "POST", body: { code: await pendingDevice(ind) } })).body.deviceToken;
    const setPin = (p: string) => call(`/outlets/${ind}/counter-pin`, { method: "PUT", token: owner, body: { pin: p } });
    assert.equal((await setPin("1111")).status, 409, "PIN already used by a waiter");
    assert.equal((await setPin("7531")).status, 200);
    assert.equal((await pin("5555", token)).status, 401, "old counter PIN stops working");
    assert.equal((await pin("7531", token)).status, 200);
    assert.ok((await call("/outlets", { token: owner })).body.outlets.find((o: any) => o.id === ind).has_counter_pin);
    // Counter accounts are not staff: they are not listed and do not use up the staff limit.
    assert.ok(!(await call("/users", { token: owner })).body.users.some((u: any) => /Counter$/.test(u.name)));
    await setPin("5555");
  });

  it("no email sign-in on the counter computer", async () => {
    const token = (await call("/devices/activate", { method: "POST", body: { code: await pendingDevice(kor) } })).body.deviceToken;
    const o = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456", deviceToken: token } });
    assert.equal(o.status, 401);
    assert.match(o.body.error, /counter PIN/);
  });

  it("revoking a computer signs it out immediately", async () => {
    const act = await call("/devices/activate", { method: "POST", body: { code: await pendingDevice(ind), label: "Old PC" } });
    const session = await pin("5555", act.body.deviceToken);
    assert.equal((await call("/auth/me", { token: session.body.token })).status, 200);

    const list = (await call("/devices", { token: owner })).body.devices;
    const dev = list.find((d: any) => d.label === "Old PC" && d.status === "active");
    assert.ok(dev, "owner sees the computer");
    assert.equal((await call(`/devices/${dev.id}`, { method: "DELETE", token: owner })).status, 200);

    assert.equal((await call("/auth/me", { token: session.body.token })).status, 401);
    assert.equal((await pin("5555", act.body.deviceToken)).status, 401);
  });

  it("download for an outlet carries the setup code in the file name", async (t) => {
    const r = await call("/downloads/desktop", { method: "POST", token: owner, body: { outletId: ind, label: "test-download" } });
    if (r.status === 404) return t.skip("installer not built on this machine");
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.match(r.body.fileName, /^Restro OS Setup - BLR-IND \[[A-Z0-9]{4}-[A-Z0-9]{4}\]\.exe$/);
    const act = await call("/devices/activate", { method: "POST", body: { code: r.body.setupCode } });
    assert.equal(act.status, 200);
    const list = (await call("/devices", { token: owner })).body.devices;
    deviceIds.push(...list.filter((d: any) => d.label === "test-download").map((d: any) => d.id));
  });
});

describe("waiter-only ordering", () => {
  it("with guest ordering off, the QR menu is view-only but guests can still call a waiter", async () => {
    const qr = (await call(`/tables?outletId=${ind}`, { token: owner })).body.tables.at(-1).qr_token;
    await call(`/admin/tenants/${tenantId}/overrides`, { method: "PUT", token: admin, body: { features: { guest_ordering: false } } });

    const page = await call(`/public/t/${qr}`);
    assert.equal(page.status, 200);
    assert.equal(page.body.guestOrdering, false);
    assert.ok(page.body.menu.length > 0, "menu still visible");

    const itemId = page.body.menu[0].items.find((i: any) => !i.variants.length).id;
    const order = await call(`/public/t/${qr}/orders`, { method: "POST", body: { items: [{ itemId, qty: 1 }] } });
    assert.equal(order.status, 403);
    assert.equal(order.body.code, "guest_ordering_off");
    assert.equal((await call(`/public/t/${qr}/requests`, { method: "POST", body: { type: "call_waiter" } })).status, 201);

    await call(`/admin/tenants/${tenantId}/overrides`, { method: "PUT", token: admin, body: { features: { guest_ordering: null } } });
    assert.equal((await call(`/public/t/${qr}`)).body.guestOrdering, true);
    // Close the waiter call so the demo floor stays clean.
    const floor = await call(`/orders/floor?outletId=${ind}`, { token: owner });
    for (const r of floor.body.requests) await call(`/orders/requests/${r.id}/resolve`, { method: "POST", token: owner });
  });
});
