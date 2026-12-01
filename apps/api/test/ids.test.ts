// Hierarchical IDs: Restaurant ID (initials + restaurant no + 4 digits), outlet numbers, Waiter IDs and counter IDs.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let admin = "";
let tenantId = "";

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await call("/auth/platform/login", { method: "POST", body: { email: process.env.SEED_SUPERADMIN_EMAIL, password: process.env.SEED_SUPERADMIN_PASSWORD } })).body.token;
});

after(async () => {
  if (tenantId) await withContext({ tenantId: null, isSuperAdmin: true }, (tx) => tx.query("delete from tenants where id = $1", [tenantId]));
  server.close();
  await pool.end();
});

describe("restaurant, outlet and staff IDs", () => {
  it("onboarding generates the Restaurant ID; outlets, waiters and counters follow the hierarchy", async () => {
    const stamp = Date.now() % 100000;
    const created = await call("/admin/tenants", {
      method: "POST", token: admin,
      body: {
        name: "Test Kitchen", plan: "growth",
        owner: { name: "Test Owner", email: `owner${stamp}@test-kitchen.test`, password: "Password1!" },
        outlet: { name: "Test Kitchen Central", code: "TK-1" },
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    tenantId = created.body.tenant.id;
    const no = String(created.body.tenant.tenant_no);
    const restaurantId: string = created.body.tenant.slug;
    assert.match(restaurantId, new RegExp(`^tk${no}\\d{4}$`), "TK + restaurant number + 4 digits");
    assert.equal(created.body.outlet.outlet_no, 1);

    const owner = (await call("/auth/login", { method: "POST", body: { email: `owner${stamp}@test-kitchen.test`, password: "Password1!", tenantSlug: restaurantId.toUpperCase() } })).body.token;
    assert.ok(owner, "owner signs in with the Restaurant ID, any letter case");

    const outlet2 = await call("/outlets", { method: "POST", token: owner, body: { name: "Test Kitchen North", code: "TK-2" } });
    assert.equal(outlet2.body.outlet.outlet_no, 2);

    const addWaiter = (name: string, pin: string, outletId: string) =>
      call("/users", { method: "POST", token: owner, body: { name, role: "waiter", pin, outletIds: [outletId] } });
    const w1 = await addWaiter("Waiter One", "4101", created.body.outlet.id);
    const w2 = await addWaiter("Waiter Two", "4102", created.body.outlet.id);
    const w3 = await addWaiter("Waiter Three", "4103", outlet2.body.outlet.id);
    assert.equal(w1.body.user.staff_code, `${no}1001`);
    assert.equal(w2.body.user.staff_code, `${no}1002`);
    assert.equal(w3.body.user.staff_code, `${no}2001`);

    const two = await call("/users", { method: "POST", token: owner, body: { name: "Two Outlets", role: "waiter", pin: "4104", outletIds: [created.body.outlet.id, outlet2.body.outlet.id] } });
    assert.equal(two.status, 400, "a waiter works at one outlet");

    // Moving a waiter to another outlet gives them that outlet's next Waiter ID.
    const moved = await call(`/users/${w2.body.user.id}`, { method: "PATCH", token: owner, body: { outletIds: [outlet2.body.outlet.id] } });
    assert.equal(moved.body.user.staff_code, `${no}2002`);

    await call(`/outlets/${created.body.outlet.id}/counter-pin`, { method: "PUT", token: owner, body: { pin: "4199" } });
    const outlets = (await call("/outlets", { token: owner })).body.outlets;
    assert.equal(outlets.find((o: any) => o.outlet_no === 1).counter_code, `${no}1000`);

    const signIn = await call("/auth/pin-login", { method: "POST", body: { staffCode: `${no}2001`, pin: "4103", device: "mobile" } });
    assert.equal(signIn.status, 200, JSON.stringify(signIn.body));
    assert.deepEqual(signIn.body.user.outletIds, [outlet2.body.outlet.id]);
  });
});
