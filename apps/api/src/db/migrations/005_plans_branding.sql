-- Subscription plans with limits and feature switches, per-restaurant overrides, and restaurant branding.

create table plans (
  code          text primary key check (code ~ '^[a-z][a-z0-9_-]{1,30}$'),
  name          text not null,
  description   text,
  price_monthly numeric(10,2) not null default 0 check (price_monthly >= 0),
  -- { "max_outlets": 1, "max_staff": 10, "max_tables": 20 }
  limits        jsonb not null default '{}'::jsonb,
  -- { "qr_ordering": true, ... }
  features      jsonb not null default '{}'::jsonb,
  is_active     boolean not null default true,
  sort_order    int not null default 0,
  updated_at    timestamptz not null default now()
);

insert into plans (code, name, description, price_monthly, limits, features, sort_order) values
  ('trial', 'Trial', '14-day trial with everything switched on, small limits', 0,
   '{"max_outlets": 1, "max_staff": 5, "max_tables": 10}',
   '{"qr_ordering": true, "online_payments": true, "kitchen_display": true, "waiter_app": true, "desktop_app": true, "reports": true, "custom_branding": false}', 0),
  ('starter', 'Starter', 'Single outlet: billing, kitchen display and QR menu', 999,
   '{"max_outlets": 1, "max_staff": 10, "max_tables": 20}',
   '{"qr_ordering": true, "online_payments": false, "kitchen_display": true, "waiter_app": false, "desktop_app": true, "reports": true, "custom_branding": false}', 1),
  ('growth', 'Growth', 'Up to 3 outlets with waiter app and online payments', 2499,
   '{"max_outlets": 3, "max_staff": 40, "max_tables": 50}',
   '{"qr_ordering": true, "online_payments": true, "kitchen_display": true, "waiter_app": true, "desktop_app": true, "reports": true, "custom_branding": true}', 2),
  ('enterprise', 'Enterprise', 'Chains: many outlets, everything included', 7999,
   '{"max_outlets": 50, "max_staff": 1000, "max_tables": 200}',
   '{"qr_ordering": true, "online_payments": true, "kitchen_display": true, "waiter_app": true, "desktop_app": true, "reports": true, "custom_branding": true}', 3);

alter table tenants drop constraint if exists tenants_plan_check;
alter table tenants add constraint tenants_plan_fk foreign key (plan) references plans (code);
alter table tenants
  add column feature_overrides jsonb not null default '{}'::jsonb,
  add column limit_overrides   jsonb not null default '{}'::jsonb;

-- Everyone signed in may read plans (to know their own limits); only the Super Admin changes them.
alter table plans enable row level security;
alter table plans force row level security;
create policy plans_read on plans for select using (true);
create policy plans_write on plans for all using (app_is_super()) with check (app_is_super());

-- Restaurants may not change their own plan or overrides: only the Super Admin updates tenants
-- (the existing tenants policy already limits writes to app_is_super()).

create table tenant_branding (
  tenant_id     uuid primary key references tenants(id) on delete cascade,
  display_name  text check (char_length(display_name) between 1 and 60),
  primary_color text check (primary_color ~ '^#[0-9a-f]{6}$'),
  logo          bytea check (octet_length(logo) <= 300000),
  logo_mime     text check (logo_mime in ('image/png', 'image/jpeg', 'image/webp')),
  version       int not null default 1,
  updated_at    timestamptz not null default now()
);
alter table tenant_branding enable row level security;
alter table tenant_branding force row level security;
create policy tenant_branding_read on tenant_branding for select using (app_is_super() or tenant_id = app_tenant());
create policy tenant_branding_write on tenant_branding for all using (app_is_super()) with check (app_is_super());

-- Guest QR page and the restaurant's own screens load branding by restaurant ID, without a session.
-- Returns nothing unless the restaurant's plan (or override) includes custom branding.
create or replace function public_branding_by_slug(p_slug text)
returns table (display_name text, primary_color text, has_logo boolean, version int, logo bytea, logo_mime text)
language sql stable security definer set search_path = public as $$
  select b.display_name, b.primary_color, b.logo is not null, b.version, b.logo, b.logo_mime
  from tenants t
  join plans p on p.code = t.plan
  join tenant_branding b on b.tenant_id = t.id
  where t.slug = lower(p_slug) and t.status = 'active'
    and coalesce((t.feature_overrides ->> 'custom_branding')::boolean, (p.features ->> 'custom_branding')::boolean, false)
$$;
revoke all on function public_branding_by_slug(text) from public;

-- Entitlements by tenant id, for checks that run before a session exists (PIN sign-in, guest QR).
create or replace function tenant_entitlements(p_tenant_id uuid)
returns table (plan text, plan_name text, features jsonb, limits jsonb)
language sql stable security definer set search_path = public as $$
  select p.code, p.name, p.features || t.feature_overrides, p.limits || t.limit_overrides
  from tenants t join plans p on p.code = t.plan
  where t.id = p_tenant_id
$$;
revoke all on function tenant_entitlements(uuid) from public;
