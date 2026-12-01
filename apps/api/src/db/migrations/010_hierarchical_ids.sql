-- Hierarchical IDs.
--   Restaurant number: tenants.tenant_no (2+ digits, unique)               e.g. 88
--   Restaurant ID:     initials + restaurant number + 4 digits (= slug)      e.g. SG883456 (stored lowercase: sg883456)
--   Outlet number:     outlets.outlet_no, 1, 2, 3 … within the restaurant
--   Staff ID:          restaurant no + outlet no + 3-digit serial            waiter 881001, counter 881000

create sequence tenant_no_seq start 10;
alter table tenants add column tenant_no int unique;
alter table outlets add column outlet_no int;
alter table users add column staff_code text;
create unique index users_staff_code_uq on users (staff_code) where staff_code is not null;

-- Restaurant initials: first letters of up to two words, A–Z only, padded with X.
create or replace function restaurant_initials(p_name text) returns text
language sql immutable as $$
  select rpad(left(coalesce(string_agg(left(w, 1), '' order by ord), ''), 2), 2, 'X')
  from (select upper(regexp_replace(w, '[^A-Za-z]', '', 'g')) as w, ord
          from regexp_split_to_table(p_name, '\s+') with ordinality as t(w, ord)) words
  where w <> ''
$$;

-- Existing restaurants get numbers and IDs.
update tenants set tenant_no = nextval('tenant_no_seq') where tenant_no is null;
update tenants set slug = lower(restaurant_initials(name) || tenant_no::text || lpad((floor(random() * 10000))::int::text, 4, '0'));
alter table tenants alter column tenant_no set not null;
alter table tenants alter column tenant_no set default nextval('tenant_no_seq');

-- Existing outlets get numbers in creation order.
update outlets o set outlet_no = n.rn
  from (select id, row_number() over (partition by tenant_id order by created_at, code) as rn from outlets) n
 where n.id = o.id;
alter table outlets alter column outlet_no set not null;
alter table outlets add constraint outlets_tenant_outlet_no_key unique (tenant_id, outlet_no);

-- Waiters belong to one outlet: their first assigned outlet. Counters to their outlet.
with w as (
  select u.id, t.tenant_no, o.outlet_no,
         row_number() over (partition by o.id order by u.created_at) as serial
    from users u
    join tenants t on t.id = u.tenant_id
    join lateral (select uo.outlet_id from user_outlets uo where uo.user_id = u.id limit 1) uo on true
    join outlets o on o.id = uo.outlet_id
   where u.role = 'waiter' and u.counter_outlet_id is null
)
update users u set staff_code = w.tenant_no::text || w.outlet_no::text || lpad(w.serial::text, 3, '0') from w where w.id = u.id;

update users u set staff_code = t.tenant_no::text || o.outlet_no::text || '000'
  from outlets o join tenants t on t.id = o.tenant_id
 where u.counter_outlet_id = o.id;

-- Waiter sign-in on the phone: Waiter ID → restaurant, outlet and PIN fingerprint (no session yet).
create or replace function auth_user_by_staff_code(p_code text)
returns table (id uuid, tenant_id uuid, tenant_slug text, tenant_status text, role text, is_active boolean, pin_lookup text, outlet_id uuid, outlet_code text, outlet_active boolean)
language sql stable security definer set search_path = public as $$
  select u.id, u.tenant_id, t.slug, t.status, u.role, u.is_active, u.pin_lookup, o.id, o.code, o.is_active
    from users u
    join tenants t on t.id = u.tenant_id
    join lateral (select uo.outlet_id from user_outlets uo where uo.user_id = u.id limit 1) uo on true
    join outlets o on o.id = uo.outlet_id
   where u.staff_code = p_code
$$;
revoke all on function auth_user_by_staff_code(text) from public;

-- The desktop app refreshes its registration (restaurant ID can be shown differently later).
create or replace function desktop_device_info(p_token_hash text)
returns table (tenant_slug text, tenant_name text, outlet_code text, outlet_name text, counter_code text)
language sql stable security definer set search_path = public as $$
  select t.slug, t.name, o.code, o.name, (select u.staff_code from users u where u.counter_outlet_id = o.id)
    from desktop_devices d join tenants t on t.id = d.tenant_id join outlets o on o.id = d.outlet_id
   where d.token_hash = p_token_hash and d.revoked_at is null and t.status = 'active'
$$;
revoke all on function desktop_device_info(text) from public;

-- Restaurant ID on the public sign-in page.
drop function if exists public_restaurant_by_slug(text);
create function public_restaurant_by_slug(p_slug text)
returns table (name text, slug text, outlets jsonb)
language sql stable security definer set search_path = public as $$
  select t.name, t.slug,
         coalesce((select jsonb_agg(jsonb_build_object('name', o.name, 'code', o.code, 'number', o.outlet_no) order by o.outlet_no)
                     from outlets o where o.tenant_id = t.id and o.is_active), '[]'::jsonb)
  from tenants t
  where t.slug = lower(p_slug) and t.status = 'active'
$$;
revoke all on function public_restaurant_by_slug(text) from public;
