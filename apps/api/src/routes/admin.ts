// Platform Super Admin: restaurants (tenants), plans with limits/features, per-restaurant overrides, branding.
import { Router } from "express";
import { z } from "zod";
import { FEATURE_KEYS, LIMIT_KEYS } from "@ros/shared";
import { withContext, type Tx } from "../db.ts";
import { requireAuth, requireSuperAdmin } from "../lib/auth.ts";
import { audit } from "../lib/audit.ts";
import { loadEntitlements, normalizeFeatures, normalizeLimits } from "../lib/entitlements.ts";
import { badRequest, conflict, notFound } from "../lib/http.ts";
import { hashPassword } from "../lib/security.ts";
import { assignRestaurantId } from "../lib/ids.ts";
import { randomUUID } from "node:crypto";

export const adminRouter = Router();
adminRouter.use(requireAuth, requireSuperAdmin);

const PLAN_CODE = z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_-]{1,30}$/, "Use lowercase letters, numbers, - and _");

async function assertPlan(tx: Tx, code: string) {
  const p = (await tx.query("select code from plans where code = $1 and is_active", [code])).rows[0];
  if (!p) throw badRequest("Unknown or inactive plan");
}

// Overview ---------------------------------------------------------------------------

adminRouter.get("/stats", async (req, res) => {
  const stats = await withContext(req.auth!.db, async (tx) => {
    const totals = (await tx.query(`select
      (select count(*) from tenants)::int as tenants,
      (select count(*) from tenants where status = 'active')::int as active_tenants,
      (select count(*) from tenants where status = 'suspended')::int as suspended_tenants,
      (select count(*) from tenants where created_at > now() - interval '30 days')::int as new_tenants_30d,
      (select count(*) from outlets)::int as outlets,
      (select count(*) from users where tenant_id is not null and is_active)::int as users,
      (select coalesce(sum(p.price_monthly), 0) from tenants t join plans p on p.code = t.plan where t.status = 'active') as mrr,
      (select count(*) from orders where created_at > now() - interval '24 hours')::int as orders_24h,
      (select coalesce(sum(total), 0) from orders where status = 'paid' and closed_at > now() - interval '24 hours') as gmv_24h`)).rows[0];
    const byPlan = (await tx.query(
      `select p.code, p.name, count(t.id)::int as tenants
         from plans p left join tenants t on t.plan = p.code
        group by p.code, p.name, p.sort_order order by p.sort_order`,
    )).rows;
    return { ...totals, byPlan };
  });
  res.json(stats);
});

// Restaurants ------------------------------------------------------------------------

adminRouter.get("/tenants", async (req, res) => {
  const tenants = await withContext(req.auth!.db, async (tx) => {
    const { rows } = await tx.query(`
      select t.id, t.name, t.slug, t.tenant_no, t.status, t.plan, p.name as plan_name, t.contact_email, t.contact_phone, t.created_at,
             (t.feature_overrides <> '{}'::jsonb or t.limit_overrides <> '{}'::jsonb) as has_overrides,
             (select count(*) from outlets o where o.tenant_id = t.id)::int as outlet_count,
             (select count(*) from users u where u.tenant_id = t.id and u.is_active)::int as user_count,
             (select u.email from users u where u.tenant_id = t.id and u.role = 'owner' order by u.created_at limit 1) as owner_email,
             (select max(o.created_at) from orders o where o.tenant_id = t.id) as last_order_at
        from tenants t join plans p on p.code = t.plan
       order by t.created_at desc`);
    return rows;
  });
  res.json({ tenants });
});

adminRouter.get("/tenants/:id", async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const data = await withContext(req.auth!.db, async (tx) => {
    const tenant = (await tx.query(
      `select id, name, slug, tenant_no, status, plan, gstin, contact_email, contact_phone, created_at, feature_overrides, limit_overrides
         from tenants where id = $1`,
      [id],
    )).rows[0];
    if (!tenant) return null;
    const plan = (await tx.query("select code, name, limits, features from plans where code = $1", [tenant.plan])).rows[0];
    const outlets = (await tx.query(
      `select o.id, o.name, o.code, o.outlet_no, o.city, o.is_active,
              (select count(*) from dining_tables d where d.outlet_id = o.id)::int as tables
         from outlets o where o.tenant_id = $1 order by o.name`,
      [id],
    )).rows;
    const users = (await tx.query(
      "select id, name, email, role, staff_code, is_active, last_login_at from users where tenant_id = $1 order by role, name",
      [id],
    )).rows;
    const branding = (await tx.query(
      "select display_name, primary_color, logo is not null as has_logo, version from tenant_branding where tenant_id = $1",
      [id],
    )).rows[0] ?? null;
    return {
      tenant,
      plan: { code: plan.code, name: plan.name, limits: normalizeLimits(plan.limits), features: normalizeFeatures(plan.features) },
      effective: await loadEntitlements(tx, id),
      usage: {
        outlets: outlets.length,
        staff: users.filter((u) => u.is_active).length,
        maxTablesInOutlet: Math.max(0, ...outlets.map((o) => o.tables)),
      },
      outlets,
      users,
      branding,
    };
  });
  if (!data) throw notFound("Restaurant not found");
  res.json(data);
});

const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  plan: PLAN_CODE.default("trial"),
  gstin: z.string().trim().max(15).optional(),
  contactEmail: z.string().trim().email().optional(),
  contactPhone: z.string().trim().max(20).optional(),
  owner: z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email(),
    password: z.string().min(8).max(200),
  }),
  outlet: z.object({
    name: z.string().trim().min(2).max(120),
    code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, "Use letters, numbers and dashes"),
    city: z.string().trim().max(80).optional(),
  }),
});

adminRouter.post("/tenants", async (req, res) => {
  const input = createTenantSchema.parse(req.body);
  const passwordHash = await hashPassword(input.owner.password);
  const result = await withContext(req.auth!.db, async (tx) => {
    await assertPlan(tx, input.plan);
    const tenant = (await tx.query(
      `insert into tenants (name, slug, plan, gstin, contact_email, contact_phone)
       values ($1, $2, $3, $4, $5, $6) returning *`,
      [input.name, `new-${randomUUID().slice(0, 12)}`, input.plan, input.gstin ?? null, input.contactEmail ?? input.owner.email, input.contactPhone ?? null],
    )).rows[0];
    // Restaurant ID: initials + restaurant number + 4 digits, e.g. SG883456.
    tenant.slug = await assignRestaurantId(tx, tenant.id);
    const outlet = (await tx.query(
      "insert into outlets (tenant_id, name, code, city, outlet_no) values ($1, $2, $3, $4, 1) returning *",
      [tenant.id, input.outlet.name, input.outlet.code, input.outlet.city ?? null],
    )).rows[0];
    const owner = (await tx.query(
      `insert into users (tenant_id, name, email, password_hash, role)
       values ($1, $2, $3, $4, 'owner') returning id, name, email, role`,
      [tenant.id, input.owner.name, input.owner.email, passwordHash],
    )).rows[0];
    await audit(tx, req, { action: "tenant.create", entity: "tenant", entityId: tenant.id, tenantId: tenant.id, meta: { slug: tenant.slug, plan: input.plan } });
    return { tenant, outlet, owner };
  });
  res.status(201).json(result);
});

const updateTenantSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  status: z.enum(["active", "suspended"]).optional(),
  plan: PLAN_CODE.optional(),
  gstin: z.string().trim().max(15).optional(),
  contactEmail: z.string().trim().email().optional(),
  contactPhone: z.string().trim().max(20).optional(),
});

adminRouter.patch("/tenants/:id", async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = updateTenantSchema.parse(req.body);
  const tenant = await withContext(req.auth!.db, async (tx) => {
    if (input.plan) await assertPlan(tx, input.plan);
    const { rows } = await tx.query(
      `update tenants set name = coalesce($2, name), status = coalesce($3, status), plan = coalesce($4, plan),
              gstin = coalesce($5, gstin), contact_email = coalesce($6, contact_email), contact_phone = coalesce($7, contact_phone)
        where id = $1 returning id, name, slug, status, plan`,
      [id, input.name ?? null, input.status ?? null, input.plan ?? null, input.gstin ?? null, input.contactEmail ?? null, input.contactPhone ?? null],
    );
    if (rows[0]) await audit(tx, req, { action: "tenant.update", entity: "tenant", entityId: id, tenantId: id, meta: input });
    return rows[0];
  });
  if (!tenant) throw notFound("Restaurant not found");
  res.json({ tenant });
});

/** Per-restaurant switches on top of the plan. null = follow the plan again. */
const overridesSchema = z.object({
  features: z.record(z.enum(FEATURE_KEYS as [string, ...string[]]), z.boolean().nullable()).default({}),
  limits: z.record(z.enum(LIMIT_KEYS as [string, ...string[]]), z.number().int().min(0).max(100_000).nullable()).default({}),
});

adminRouter.put("/tenants/:id/overrides", async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = overridesSchema.parse(req.body);
  const effective = await withContext(req.auth!.db, async (tx) => {
    const t = (await tx.query("select feature_overrides, limit_overrides from tenants where id = $1 for update", [id])).rows[0];
    if (!t) throw notFound("Restaurant not found");
    const merge = (current: Record<string, unknown>, changes: Record<string, unknown>) => {
      const next = { ...current };
      for (const [k, v] of Object.entries(changes)) {
        if (v === null) delete next[k];
        else next[k] = v;
      }
      return next;
    };
    const features = merge(t.feature_overrides, input.features);
    const limits = merge(t.limit_overrides, input.limits);
    await tx.query("update tenants set feature_overrides = $2, limit_overrides = $3 where id = $1", [id, JSON.stringify(features), JSON.stringify(limits)]);
    await audit(tx, req, { action: "tenant.overrides", entity: "tenant", entityId: id, tenantId: id, meta: input });
    return loadEntitlements(tx, id);
  });
  res.json({ effective });
});

// Branding ---------------------------------------------------------------------------

const brandingSchema = z.object({
  displayName: z.string().trim().min(1).max(60).nullable().optional(),
  primaryColor: z.string().trim().toLowerCase().regex(/^#[0-9a-f]{6}$/, "Use a hex colour like #1d4ed8").nullable().optional(),
  /** base64 image data (PNG, JPEG or WebP, ≤ 300 KB), or null to remove the logo. */
  logoBase64: z.string().max(420_000).nullable().optional(),
});

/** Checks the file's real type from its first bytes; the browser's claim is not trusted. SVG is refused (it can carry scripts). */
function sniffImage(buf: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

adminRouter.put("/tenants/:id/branding", async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const input = brandingSchema.parse(req.body);
  let logo: Buffer | null | undefined;
  let mime: string | null | undefined;
  if (input.logoBase64 === null) {
    logo = null;
    mime = null;
  } else if (input.logoBase64 !== undefined) {
    logo = Buffer.from(input.logoBase64.replace(/^data:[^,]+,/, ""), "base64");
    if (logo.length > 300_000) throw badRequest("The logo must be 300 KB or smaller");
    mime = sniffImage(logo);
    if (!mime) throw badRequest("The logo must be a PNG, JPEG or WebP image");
  }
  const branding = await withContext(req.auth!.db, async (tx) => {
    const exists = (await tx.query("select 1 from tenants where id = $1", [id])).rows[0];
    if (!exists) throw notFound("Restaurant not found");
    const row = (await tx.query(
      `insert into tenant_branding (tenant_id, display_name, primary_color, logo, logo_mime)
       values ($1, $2, $3, $4, $5)
       on conflict (tenant_id) do update set
         display_name = case when $6 then excluded.display_name else tenant_branding.display_name end,
         primary_color = case when $7 then excluded.primary_color else tenant_branding.primary_color end,
         logo = case when $8 then excluded.logo else tenant_branding.logo end,
         logo_mime = case when $8 then excluded.logo_mime else tenant_branding.logo_mime end,
         version = tenant_branding.version + 1, updated_at = now()
       returning display_name, primary_color, logo is not null as has_logo, version`,
      [id, input.displayName ?? null, input.primaryColor ?? null, logo ?? null, mime ?? null,
        input.displayName !== undefined, input.primaryColor !== undefined, logo !== undefined],
    )).rows[0];
    await audit(tx, req, { action: "tenant.branding", entity: "tenant", entityId: id, tenantId: id,
      meta: { displayName: input.displayName, primaryColor: input.primaryColor, logoChanged: logo !== undefined } });
    return row;
  });
  res.json({ branding });
});

// Plans ------------------------------------------------------------------------------

adminRouter.get("/plans", async (req, res) => {
  const plans = await withContext(req.auth!.db, async (tx) =>
    (await tx.query(
      `select p.*, (select count(*) from tenants t where t.plan = p.code)::int as tenants
         from plans p order by p.sort_order, p.price_monthly`,
    )).rows.map((p) => ({ ...p, limits: normalizeLimits(p.limits), features: normalizeFeatures(p.features) })),
  );
  res.json({ plans });
});

const planSchema = z.object({
  name: z.string().trim().min(2).max(40),
  description: z.string().trim().max(200).nullable().optional(),
  priceMonthly: z.number().min(0).max(1_000_000),
  limits: z.record(z.enum(LIMIT_KEYS as [string, ...string[]]), z.number().int().min(0).max(100_000)),
  features: z.record(z.enum(FEATURE_KEYS as [string, ...string[]]), z.boolean()),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

adminRouter.post("/plans", async (req, res) => {
  const input = planSchema.extend({ code: PLAN_CODE }).parse(req.body);
  const plan = await withContext(req.auth!.db, async (tx) => {
    const exists = (await tx.query("select 1 from plans where code = $1", [input.code])).rows[0];
    if (exists) throw conflict("A plan with that code already exists");
    const row = (await tx.query(
      `insert into plans (code, name, description, price_monthly, limits, features, sort_order)
       values ($1, $2, $3, $4, $5, $6, $7) returning *`,
      [input.code, input.name, input.description ?? null, input.priceMonthly,
        JSON.stringify(normalizeLimits(input.limits)), JSON.stringify(normalizeFeatures(input.features)), input.sortOrder ?? 99],
    )).rows[0];
    await audit(tx, req, { action: "plan.create", entity: "plan", entityId: input.code, tenantId: null, meta: input });
    return row;
  });
  res.status(201).json({ plan });
});

adminRouter.patch("/plans/:code", async (req, res) => {
  const code = PLAN_CODE.parse(req.params.code);
  const input = planSchema.partial().parse(req.body);
  const plan = await withContext(req.auth!.db, async (tx) => {
    const current = (await tx.query("select * from plans where code = $1 for update", [code])).rows[0];
    if (!current) throw notFound("Plan not found");
    if (input.isActive === false) {
      const using = (await tx.query("select count(*)::int as n from tenants where plan = $1", [code])).rows[0].n;
      if (using) throw conflict(`${using} restaurant(s) are on this plan. Move them to another plan first.`);
    }
    const row = (await tx.query(
      `update plans set name = $2, description = $3, price_monthly = $4, limits = $5, features = $6,
              is_active = $7, sort_order = $8, updated_at = now()
        where code = $1 returning *`,
      [code, input.name ?? current.name, input.description !== undefined ? input.description : current.description,
        input.priceMonthly ?? current.price_monthly,
        JSON.stringify(input.limits ? normalizeLimits({ ...current.limits, ...input.limits }) : current.limits),
        JSON.stringify(input.features ? normalizeFeatures({ ...current.features, ...input.features }) : current.features),
        input.isActive ?? current.is_active, input.sortOrder ?? current.sort_order],
    )).rows[0];
    await audit(tx, req, { action: "plan.update", entity: "plan", entityId: code, tenantId: null, meta: input });
    return row;
  });
  res.json({ plan });
});
