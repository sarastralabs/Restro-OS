// Proves tenants cannot see each other's data, both through the API and directly in the database.
// Needs a migrated + seeded database (pnpm db:migrate && pnpm db:seed).
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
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

const SLUG_BY_DOMAIN: Record<string, string> = { "spicegarden.test": "sg883456", "urbanbites.test": "ub894210" };

/** Restaurant users sign in on their restaurant's page; anyone else goes through the platform login. */
async function login(email: string, password: string) {
  const tenantSlug = SLUG_BY_DOMAIN[email.split("@")[1]];
  const r = tenantSlug
    ? await call("/auth/login", { method: "POST", body: { email, password, tenantSlug } })
    : await call("/auth/platform/login", { method: "POST", body: { email, password } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body as { token: string; user: { tenantId: string; outletIds: string[] } };
}

describe("tenant isolation", () => {
  it("database: with one tenant's context, other tenants' rows are invisible", async () => {
    const spice = (await pool.query("select * from auth_outlet_by_code('sg883456', 'BLR-IND')")).rows[0];
    const rows = await withContext({ tenantId: spice.tenant_id, isSuperAdmin: false }, async (tx) => ({
      tenants: (await tx.query("select slug from tenants")).rows.map((r) => r.slug),
      outletTenants: new Set((await tx.query("select tenant_id from outlets")).rows.map((r) => r.tenant_id)),
    }));
    assert.deepEqual(rows.tenants, ["sg883456"]);
    assert.deepEqual([...rows.outletTenants], [spice.tenant_id]);
  });

  it("database: with no context, nothing is visible", async () => {
    const count = await withContext({ tenantId: null, isSuperAdmin: false }, async (tx) =>
      (await tx.query("select count(*)::int as n from users")).rows[0].n,
    );
    assert.equal(count, 0);
  });

  it("database: a tenant cannot insert rows into another tenant", async () => {
    const spice = (await pool.query("select * from auth_outlet_by_code('sg883456', 'BLR-IND')")).rows[0];
    const urban = (await pool.query("select * from auth_outlet_by_code('ub894210', 'MUM-AND')")).rows[0];
    await assert.rejects(
      withContext({ tenantId: spice.tenant_id, isSuperAdmin: false }, (tx) =>
        tx.query("insert into outlets (tenant_id, name, code) values ($1, 'Hijack', 'HIJACK')", [urban.tenant_id]),
      ),
      /row-level security/,
    );
  });

  it("API: owners only see their own outlets and staff", async () => {
    const spice = await login("owner@spicegarden.test", "Owner!2026");
    const urban = await login("owner@urbanbites.test", "Owner!2026");

    const spiceOutlets = await call("/outlets", { token: spice.token });
    const urbanOutlets = await call("/outlets", { token: urban.token });
    assert.ok(spiceOutlets.body.outlets.length >= 2);
    assert.ok(urbanOutlets.body.outlets.every((o: any) => !o.code.startsWith("BLR")));

    const urbanUsers = await call("/users", { token: urban.token });
    assert.ok(urbanUsers.body.users.every((u: any) => !String(u.email ?? "").includes("spicegarden")));

    // Editing another tenant's outlet by id looks like "not found".
    const target = spiceOutlets.body.outlets[0].id;
    const hijack = await call(`/outlets/${target}`, { method: "PATCH", token: urban.token, body: { name: "Hijacked" } });
    assert.equal(hijack.status, 404);
  });

  it("API: restaurant users cannot reach Super Admin routes", async () => {
    const spice = await login("owner@spicegarden.test", "Owner!2026");
    const r = await call("/admin/tenants", { token: spice.token });
    assert.equal(r.status, 403);
  });

  it("API: a manager cannot create an owner or assign outlets they do not run", async () => {
    const mgr = await login("manager@spicegarden.test", "Manager!2026");
    const owner = await login("owner@spicegarden.test", "Owner!2026");
    const other = owner.user.outletIds.find((id) => !mgr.user.outletIds.includes(id))!;

    const asOwner = await call("/users", { method: "POST", token: mgr.token,
      body: { name: "Sneaky", role: "owner", email: "sneaky@x.test", password: "Password1!" } });
    assert.equal(asOwner.status, 403);

    const wrongOutlet = await call("/users", { method: "POST", token: mgr.token,
      body: { name: "Wrong Outlet", role: "waiter", pin: "9876", outletIds: [other] } });
    assert.equal(wrongOutlet.status, 403);
  });

  it("API: sign-in is scoped: restaurant page for staff, platform login for the Super Admin only", async () => {
    const post = (path: string, body: object) => call(path, { method: "POST", body });
    // Right password, wrong restaurant page.
    assert.equal((await post("/auth/login", { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "ub894210" })).status, 401);
    // The Super Admin cannot sign in on a restaurant page, and owners cannot use the platform login.
    const admin = { email: process.env.SEED_SUPERADMIN_EMAIL!, password: process.env.SEED_SUPERADMIN_PASSWORD! };
    assert.equal((await post("/auth/login", { ...admin, tenantSlug: "sg883456" })).status, 401);
    assert.equal((await post("/auth/platform/login", { email: "owner@spicegarden.test", password: "Owner!2026" })).status, 401);
    assert.equal((await post("/auth/platform/login", admin)).status, 200);
    // The restaurant page shows only its name and outlets.
    const page = await call("/public/restaurants/sg883456");
    assert.equal(page.body.restaurant.name, "Spice Garden");
    assert.deepEqual(Object.keys(page.body.restaurant.outlets[0]).sort(), ["code", "name", "number"]);
    assert.equal((await call("/public/restaurants/no-such-place")).status, 404);
  });

  it("API: waiters sign in with their Waiter ID + PIN and are locked to that ID's outlet", async () => {
    const waiter = (staffCode: string, pin: string) => call("/auth/pin-login", { method: "POST", body: { staffCode, pin, device: "mobile" } });
    const r = await waiter("881001", "1111");
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, "waiter");
    assert.equal(r.body.user.staffCode, "881001");
    assert.equal(r.body.user.tenantSlug, "sg883456");
    const outlets = (await call("/outlets", { token: r.body.token })).body.outlets;
    assert.deepEqual(outlets.map((o: any) => o.code), ["BLR-IND"], "outlet 1 of restaurant 88");
    assert.equal((await waiter("881001", "9999")).status, 401, "wrong PIN");
    assert.equal((await waiter("882001", "1111")).status, 401, "no such waiter at outlet 2");
    assert.equal((await waiter("881000", "5555")).status, 401, "the counter ID is not a waiter");
  });

  it("API: each PIN role signs in only on its own app (waiters: mobile; counter: desktop)", async () => {
    const desktop = (p: string) => call("/auth/pin-login", { method: "POST", body: { tenantSlug: "sg883456", pin: p, device: "desktop" } });
    assert.equal((await desktop("1111")).status, 401, "waiter PIN refused on desktop");
    assert.equal((await desktop("5555")).status, 401, "desktop PINs need a registered computer (see devices.test.ts)");
    const noApp = await call("/auth/pin-login", { method: "POST", body: { staffCode: "881001", pin: "1111" } });
    assert.equal(noApp.status, 400, "no PIN sign-in without an app (the web browser)");
  });

  it("API: suspending a restaurant blocks its logins immediately", async () => {
    const admin = await login(process.env.SEED_SUPERADMIN_EMAIL!, process.env.SEED_SUPERADMIN_PASSWORD!);
    const urban = await login("owner@urbanbites.test", "Owner!2026");
    const tenantId = urban.user.tenantId;
    try {
      const s = await call(`/admin/tenants/${tenantId}`, { method: "PATCH", token: admin.token, body: { status: "suspended" } });
      assert.equal(s.status, 200);
      assert.equal((await call("/outlets", { token: urban.token })).status, 401);
      assert.equal((await call("/auth/login", { method: "POST", body: { email: "owner@urbanbites.test", password: "Owner!2026", tenantSlug: "ub894210" } })).status, 401);
    } finally {
      await call(`/admin/tenants/${tenantId}`, { method: "PATCH", token: admin.token, body: { status: "active" } });
    }
  });
});
