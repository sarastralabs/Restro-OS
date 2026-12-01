-- Keep the name the owner gave the computer when downloading; the PC's own name is only a fallback.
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
         label = coalesce(label, nullif(left(p_label, 60), ''))
   where id = d.id;
  return query
    select d.id, t.id, t.slug, t.name, o.id, o.code, o.name
      from tenants t join outlets o on o.id = d.outlet_id
     where t.id = d.tenant_id and t.status = 'active' and o.is_active;
end $$;
revoke all on function desktop_device_activate(text, text, text) from public;
