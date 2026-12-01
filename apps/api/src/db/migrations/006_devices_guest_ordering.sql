-- 1) Guest ordering becomes its own switch: with it off, the table QR shows a view-only menu and waiters take orders.
update plans set features = features || '{"guest_ordering": true}'::jsonb where not (features ? 'guest_ordering');

-- 2) Desktop app installs are registered devices, each locked to one outlet.
--    Download → pending device with a one-time setup code (expires in 7 days).
--    First launch → the app exchanges the code for a long-lived device token. Only hashes are stored.
create table desktop_devices (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null,
  outlet_id             uuid not null,
  label                 text,
  setup_code_hash       text unique,
  setup_expires_at      timestamptz,
  token_hash            text unique,
  activated_at          timestamptz,
  last_seen_at          timestamptz,
  revoked_at            timestamptz,
  created_by            uuid,
  created_at            timestamptz not null default now(),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade
);
create index desktop_devices_tenant_idx on desktop_devices (tenant_id, created_at desc);

alter table desktop_devices enable row level security;
alter table desktop_devices force row level security;
create policy desktop_devices_isolation on desktop_devices
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

-- The app has no session when it activates, so activation runs as a narrow SECURITY DEFINER function.
-- One-time: the setup code is cleared once used.
create or replace function desktop_device_activate(p_code_hash text, p_token_hash text, p_label text)
returns table (device_id uuid, tenant_id uuid, tenant_slug text, tenant_name text, outlet_id uuid, outlet_code text, outlet_name text)
language plpgsql volatile security definer set search_path = public as $$
declare d desktop_devices;
begin
  select * into d from desktop_devices
   where setup_code_hash = p_code_hash and revoked_at is null and activated_at is null and setup_expires_at > now()
   for update;
  if not found then return; end if;
  update desktop_devices
     set token_hash = p_token_hash, setup_code_hash = null, activated_at = now(), last_seen_at = now(),
         label = coalesce(nullif(left(p_label, 60), ''), label)
   where id = d.id;
  return query
    select d.id, t.id, t.slug, t.name, o.id, o.code, o.name
      from tenants t join outlets o on o.id = d.outlet_id
     where t.id = d.tenant_id and t.status = 'active' and o.is_active;
end $$;
revoke all on function desktop_device_activate(text, text, text) from public;

-- Sign-in from a desktop app: which restaurant and outlet the device belongs to (revoked devices: nothing).
create or replace function desktop_device_by_token(p_token_hash text)
returns table (device_id uuid, tenant_id uuid, tenant_slug text, outlet_id uuid, outlet_code text)
language plpgsql volatile security definer set search_path = public as $$
begin
  update desktop_devices set last_seen_at = now() where token_hash = p_token_hash and revoked_at is null;
  return query
    select d.id, t.id, t.slug, o.id, o.code
      from desktop_devices d join tenants t on t.id = d.tenant_id join outlets o on o.id = d.outlet_id
     where d.token_hash = p_token_hash and d.revoked_at is null and t.status = 'active' and o.is_active;
end $$;
revoke all on function desktop_device_by_token(text) from public;
