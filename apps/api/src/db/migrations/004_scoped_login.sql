-- Restaurant staff sign in on their restaurant's own page, so login checks the restaurant too.
drop function if exists auth_user_by_email(text);
create function auth_user_by_email(p_email text)
returns table (id uuid, tenant_id uuid, role text, password_hash text, is_active boolean, tenant_status text, tenant_slug text)
language sql stable security definer set search_path = public as $$
  select u.id, u.tenant_id, u.role, u.password_hash, u.is_active, t.status, t.slug
  from users u
  left join tenants t on t.id = u.tenant_id
  where lower(u.email) = lower(p_email)
$$;
revoke all on function auth_user_by_email(text) from public;

-- Public restaurant login page: name and active outlets (for staff PIN), nothing else.
create or replace function public_restaurant_by_slug(p_slug text)
returns table (name text, slug text, outlets jsonb)
language sql stable security definer set search_path = public as $$
  select t.name, t.slug,
         coalesce((select jsonb_agg(jsonb_build_object('name', o.name, 'code', o.code) order by o.name)
                     from outlets o where o.tenant_id = t.id and o.is_active), '[]'::jsonb)
  from tenants t
  where t.slug = lower(p_slug) and t.status = 'active'
$$;
revoke all on function public_restaurant_by_slug(text) from public;
