-- Phase 0 foundation: tenants, outlets, users, roles, audit log.
-- Every tenant-owned table carries tenant_id and is protected by Row-Level Security.
-- The API connects as the non-owner role `ros_app`, so RLS always applies to it.

create extension if not exists pgcrypto;

-- Request context helpers. The API sets these with set_config(..., true) per transaction.
create or replace function app_tenant() returns uuid
language sql stable as $$
  select nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

create or replace function app_is_super() returns boolean
language sql stable as $$
  select coalesce(current_setting('app.is_super_admin', true), '') = 'true'
$$;

create or replace function touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Tenants (restaurant brands) --------------------------------------------------
create table tenants (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  slug          text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  status        text not null default 'active' check (status in ('active', 'suspended')),
  plan          text not null default 'trial' check (plan in ('trial', 'starter', 'growth', 'enterprise')),
  gstin         text,
  contact_email text,
  contact_phone text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create trigger tenants_touch before update on tenants for each row execute function touch_updated_at();

-- Outlets (branches) ------------------------------------------------------------
create table outlets (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references tenants(id) on delete cascade,
  name       text not null,
  code       text not null check (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  address    text,
  city       text,
  phone      text,
  gstin      text,
  timezone   text not null default 'Asia/Kolkata',
  currency   text not null default 'INR',
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, code),
  unique (tenant_id, id)
);
create index outlets_tenant_idx on outlets (tenant_id);
create trigger outlets_touch before update on outlets for each row execute function touch_updated_at();

-- Users -------------------------------------------------------------------------
-- tenant_id is null only for platform super admins.
-- pin_lookup = HMAC(server secret, tenant_id:pin), so a PIN is unique inside a tenant
-- and can be looked up without storing it in plain text.
create table users (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid references tenants(id) on delete cascade,
  name          text not null,
  email         text,
  phone         text,
  password_hash text,
  pin_lookup    text,
  role          text not null check (role in ('super_admin', 'owner', 'manager', 'cashier', 'waiter', 'kitchen')),
  is_active     boolean not null default true,
  last_login_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((role = 'super_admin') = (tenant_id is null)),
  check (email is not null or pin_lookup is not null),
  unique (tenant_id, id)
);
create unique index users_email_uq on users (lower(email)) where email is not null;
create unique index users_pin_uq on users (tenant_id, pin_lookup) where pin_lookup is not null;
create index users_tenant_idx on users (tenant_id);
create trigger users_touch before update on users for each row execute function touch_updated_at();

-- Which outlets a manager/staff member works at. Owners implicitly have all outlets.
create table user_outlets (
  tenant_id uuid not null,
  user_id   uuid not null,
  outlet_id uuid not null,
  primary key (user_id, outlet_id),
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade
);
create index user_outlets_outlet_idx on user_outlets (outlet_id);

-- Per-tenant overrides of the default role permissions.
create table role_permissions (
  tenant_id   uuid not null references tenants(id) on delete cascade,
  role        text not null check (role in ('owner', 'manager', 'cashier', 'waiter', 'kitchen')),
  permissions text[] not null,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, role)
);

-- Audit log -----------------------------------------------------------------------
create table audit_logs (
  id            bigint generated always as identity primary key,
  tenant_id     uuid references tenants(id) on delete cascade,
  outlet_id     uuid,
  actor_user_id uuid,
  actor_role    text,
  action        text not null,
  entity        text,
  entity_id     text,
  meta          jsonb not null default '{}'::jsonb,
  ip            text,
  created_at    timestamptz not null default now()
);
create index audit_logs_tenant_idx on audit_logs (tenant_id, created_at desc);

-- Row-Level Security --------------------------------------------------------------
alter table tenants          enable row level security;
alter table tenants          force  row level security;
alter table outlets          enable row level security;
alter table outlets          force  row level security;
alter table users            enable row level security;
alter table users            force  row level security;
alter table user_outlets     enable row level security;
alter table user_outlets     force  row level security;
alter table role_permissions enable row level security;
alter table role_permissions force  row level security;
alter table audit_logs       enable row level security;
alter table audit_logs       force  row level security;

create policy tenants_isolation on tenants
  using (app_is_super() or id = app_tenant())
  with check (app_is_super());

create policy outlets_isolation on outlets
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

create policy users_isolation on users
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

create policy user_outlets_isolation on user_outlets
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

create policy role_permissions_isolation on role_permissions
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

create policy audit_logs_isolation on audit_logs
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

-- Login lookups ---------------------------------------------------------------------
-- Before login there is no tenant context, so these narrow SECURITY DEFINER functions
-- return only what sign-in needs. They run as the owner and bypass RLS by design.

create or replace function auth_user_by_email(p_email text)
returns table (id uuid, tenant_id uuid, role text, password_hash text, is_active boolean, tenant_status text)
language sql stable security definer set search_path = public as $$
  select u.id, u.tenant_id, u.role, u.password_hash, u.is_active, t.status
  from users u
  left join tenants t on t.id = u.tenant_id
  where lower(u.email) = lower(p_email)
$$;

create or replace function auth_outlet_by_code(p_tenant_slug text, p_outlet_code text)
returns table (outlet_id uuid, tenant_id uuid, outlet_active boolean, tenant_status text)
language sql stable security definer set search_path = public as $$
  select o.id, o.tenant_id, o.is_active, t.status
  from outlets o
  join tenants t on t.id = o.tenant_id
  where t.slug = lower(p_tenant_slug) and o.code = upper(p_outlet_code)
$$;

create or replace function auth_user_by_pin(p_outlet_id uuid, p_pin_lookup text)
returns table (id uuid, tenant_id uuid, role text, is_active boolean)
language sql stable security definer set search_path = public as $$
  select u.id, u.tenant_id, u.role, u.is_active
  from users u
  join outlets o on o.id = p_outlet_id and o.tenant_id = u.tenant_id
  where u.pin_lookup = p_pin_lookup
    and (u.role = 'owner'
         or exists (select 1 from user_outlets uo where uo.user_id = u.id and uo.outlet_id = p_outlet_id))
$$;

create or replace function auth_touch_login(p_user_id uuid)
returns void
language sql volatile security definer set search_path = public as $$
  update users set last_login_at = now() where id = p_user_id
$$;

revoke all on function auth_user_by_email(text) from public;
revoke all on function auth_outlet_by_code(text, text) from public;
revoke all on function auth_user_by_pin(uuid, text) from public;
revoke all on function auth_touch_login(uuid) from public;
