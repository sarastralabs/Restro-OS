-- PIN lookup also says whether the match is an outlet's counter account (desktop app accepts only those).
drop function if exists auth_user_by_pin(uuid, text);
create function auth_user_by_pin(p_outlet_id uuid, p_pin_lookup text)
returns table (id uuid, tenant_id uuid, role text, is_active boolean, counter_outlet_id uuid)
language sql stable security definer set search_path = public as $$
  select u.id, u.tenant_id, u.role, u.is_active, u.counter_outlet_id
  from users u
  join outlets o on o.id = p_outlet_id and o.tenant_id = u.tenant_id
  where u.pin_lookup = p_pin_lookup
    and (u.role = 'owner'
         or exists (select 1 from user_outlets uo where uo.user_id = u.id and uo.outlet_id = p_outlet_id))
$$;
revoke all on function auth_user_by_pin(uuid, text) from public;
grant execute on function auth_user_by_pin(uuid, text) to ros_app;
