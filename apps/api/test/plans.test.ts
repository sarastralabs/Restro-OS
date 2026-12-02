// Plans, per-restaurant switches, limits and branding, enforced by the API.
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { createApp } from "../src/app.ts";
import { pool, withContext } from "../src/db.ts";

let base = "";
let server: ReturnType<ReturnType<typeof createApp>["listen"]>;
let admin = "";
let spiceOwner = "";
let urbanOwner = "";
let spiceId = "";
let urbanId = "";

// 1x1 transparent PNG.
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

const overrides = (id: string, body: object) => call(`/admin/tenants/${id}/overrides`, { method: "PUT", token: admin, body });

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  admin = (await call("/auth/platform/login", { method: "POST", body: { email: process.env.SEED_SUPERADMIN_EMAIL, password: process.env.SEED_SUPERADMIN_PASSWORD } })).body.token;
  const s = await call("/auth/login", { method: "POST", body: { email: "owner@spicegarden.test", password: "Owner!2026", tenantSlug: "sg883456" } });
  const u = await call("/auth/login", { method: "POST", body: { email: "owner@urbanbites.test", password: "Owner!2026", tenantSlug: "ub894210" } });
  spiceOwner = s.body.token;
  urbanOwner = u.body.token;
  spiceId = s.body.user.tenantId;
  urbanId = u.body.user.tenantId;
});

after(async () => {
  // Put the demo restaurants back the way the seed left them.
  const reset = { features: Object.fromEntries(["qr_ordering", "online_payments", "kitchen_display", "waiter_app", "desktop_app", "reports", "custom_branding"].map((k) => [k, null])), limits: { max_outlets: null, max_staff: null, max_tables: null } };
  await overrides(spiceId, reset);
  // The seed gives Spice Garden the kitchen screen (Indiranagar demo); keep that.
  await overrides(spiceId, { features: { kitchen_display: true } });
  await overrides(urbanId, reset);
  await call(`/admin/tenants/${urbanId}/branding`, { method: "PUT", token: admin, body: { displayName: null, primaryColor: null, logoBase64: null } });
  server.close();
  await pool.end();
});

describe("plans and entitlements", () => {
  it("the session carries the plan's features and limits", async () => {
    const me = await call("/auth/me", { token: urbanOwner });
    assert.equal(me.body.user.entitlements.plan, "trial");
    assert.equal(me.body.user.entitlements.limits.max_outlets, 1);
    assert.equal(me.body.user.entitlements.features.custom_branding, false);
  });

  it("outlet, staff and table limits are enforced", async () => {
    const outlet = await call("/outlets", { method: "POST", token: urbanOwner, body: { name: "Urban Bites Bandra", code: "MUM-BAN" } });
    assert.equal(outlet.status, 403);
    assert.equal(outlet.body.code, "plan_limit");
    assert.match(outlet.body.error, /allows 1 outlets/);

    // A per-restaurant override lifts the limit without changing the plan.
    await overrides(urbanId, { limits: { max_outlets: 2 } });
    const ok = await call("/outlets", { method: "POST", token: urbanOwner, body: { name: "Urban Bites Bandra", code: `MUM-B${Date.now() % 10000}` } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    // Clean up the extra outlet directly (there is no delete endpoint), so the test can run again.
    await withContext({ tenantId: null, isSuperAdmin: true }, (tx) => tx.query("delete from outlets where id = $1", [ok.body.outlet.id]));

    await overrides(urbanId, { limits: { max_tables: 1 } });
    const outlets = (await call("/outlets", { token: urbanOwner })).body.outlets;
    const t1 = await call("/tables/bulk", { method: "POST", token: urbanOwner, body: { outletId: outlets[0].id, prefix: "Z", from: 1, to: 3 } });
    assert.equal(t1.status, 403, "3 tables over a limit of 1");

    await overrides(urbanId, { limits: { max_staff: 1 } });
    const staff = await call("/users", { method: "POST", token: urbanOwner, body: { name: "Extra Waiter", role: "waiter", pin: "8765", outletIds: [outlets[0].id] } });
    assert.equal(staff.status, 403);
  });

  it("switching a feature off takes effect immediately, for the API and for staff apps", async () => {
    await overrides(spiceId, { features: { reports: false, waiter_app: false, qr_ordering: false } });

    const me = await call("/auth/me", { token: spiceOwner });
    assert.ok(!me.body.user.permissions.includes("reports.view"), "reports permission removed");
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await call(`/reports/summary?from=${today}&to=${today}`, { token: spiceOwner })).status, 403);

    const waiter = await call("/auth/pin-login", { method: "POST", body: { staffCode: "881001", pin: "1111", device: "mobile" } });
    assert.equal(waiter.status, 403);
    assert.match(waiter.body.error, /waiter app is not included/);

    const outletId = (await call("/outlets", { token: spiceOwner })).body.outlets.find((o: any) => o.code === "BLR-IND").id;
    const token = (await call(`/tables?outletId=${outletId}`, { token: spiceOwner })).body.tables[0].qr_token;
    assert.equal((await call(`/public/t/${token}`)).status, 404, "QR menu hidden when QR ordering is off");

    // null = back to the plan.
    await overrides(spiceId, { features: { reports: null, waiter_app: null, qr_ordering: null } });
    assert.equal((await call(`/public/t/${token}`)).status, 200);
    assert.equal((await call("/auth/pin-login", { method: "POST", body: { staffCode: "881001", pin: "1111", device: "mobile" } })).status, 200);
  });

  it("restaurants cannot read or change plans", async () => {
    assert.equal((await call("/admin/plans", { token: spiceOwner })).status, 403);
    assert.equal((await call(`/admin/tenants/${spiceId}/overrides`, { method: "PUT", token: spiceOwner, body: { features: { reports: true } } })).status, 403);
  });

  it("plan edits apply to every restaurant on the plan", async () => {
    const before = (await call("/admin/plans", { token: admin })).body.plans.find((p: any) => p.code === "trial");
    await call("/admin/plans/trial", { method: "PATCH", token: admin, body: { limits: { max_outlets: 4 } } });
    assert.equal((await call("/auth/me", { token: urbanOwner })).body.user.entitlements.limits.max_outlets, 2, "the per-restaurant override (2) still wins");
    await overrides(urbanId, { limits: { max_outlets: null } });
    assert.equal((await call("/auth/me", { token: urbanOwner })).body.user.entitlements.limits.max_outlets, 4);
    await call("/admin/plans/trial", { method: "PATCH", token: admin, body: { limits: before.limits } });
    const blocked = await call("/admin/plans/trial", { method: "PATCH", token: admin, body: { isActive: false } });
    assert.equal(blocked.status, 409, "cannot retire a plan restaurants are on");
  });

  it("branding: set by the Super Admin, shown only when the plan includes it", async () => {
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>").toString("base64");
    assert.equal((await call(`/admin/tenants/${urbanId}/branding`, { method: "PUT", token: admin, body: { logoBase64: svg } })).status, 400, "SVG refused");

    await overrides(urbanId, { features: { custom_branding: true } });
    const set = await call(`/admin/tenants/${urbanId}/branding`, { method: "PUT", token: admin, body: { displayName: "Urban Bites", primaryColor: "#1d4ed8", logoBase64: PNG } });
    assert.equal(set.status, 200, JSON.stringify(set.body));

    const pub = await call("/public/branding/ub894210");
    assert.equal(pub.body.branding.primaryColor, "#1d4ed8");
    const logo = await call(pub.body.branding.logoUrl);
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get("content-type"), "image/png");

    const me = await call("/auth/me", { token: urbanOwner });
    assert.equal(me.body.user.branding.displayName, "Urban Bites");

    // Plan without custom branding: the restaurant keeps product branding.
    await overrides(urbanId, { features: { custom_branding: false } });
    assert.equal((await call("/public/branding/ub894210")).body.branding, null);
    assert.equal((await call(pub.body.branding.logoUrl)).status, 404);
  });

  it("desktop download is offered only to plans with the desktop app", async () => {
    const r = await call("/downloads/desktop", { token: spiceOwner });
    assert.equal(r.status, 200);
    assert.equal(typeof r.body.available, "boolean");
    await overrides(spiceId, { features: { desktop_app: false } });
    assert.equal((await call("/downloads/desktop", { token: spiceOwner })).status, 403);
    assert.equal((await call("/downloads/desktop/not-a-token")).status, 404);
  });
});
