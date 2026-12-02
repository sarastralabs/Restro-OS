-- Every order goes straight to the kitchen (no staff approval of guest QR items), and each outlet chooses
-- whether it has a kitchen screen. With one, cooks sign in on the desktop app with the outlet's kitchen PIN.
select set_config('app.is_super_admin', 'true', true);

-- Kitchen screen per outlet (owner's switch; the plan's "Kitchen display" feature must also allow it).
alter table outlets add column kitchen_screen boolean not null default false;

-- The kitchen is a kitchen-role account tied to the outlet (one per outlet), like the counter account.
alter table users add column kitchen_outlet_id uuid references outlets(id) on delete cascade;
create unique index users_kitchen_outlet_uq on users (kitchen_outlet_id) where kitchen_outlet_id is not null;
alter table users add constraint users_kitchen_is_kitchen check (kitchen_outlet_id is null or role = 'kitchen');

-- Guest items still waiting for approval go to the kitchen now: one ticket per order and station.
do $$
declare
  r record;
  n int;
  kot uuid;
begin
  for r in
    select distinct oi.order_id, oi.station, o.tenant_id, o.outlet_id
      from order_items oi join orders o on o.id = oi.order_id
     where oi.status = 'pending' and o.status in ('open', 'billed')
  loop
    insert into outlet_counters (tenant_id, outlet_id, day, kind, value)
    select ot.tenant_id, ot.id, (now() at time zone ot.timezone)::date, 'kot', 1 from outlets ot where ot.id = r.outlet_id
    on conflict (outlet_id, day, kind) do update set value = outlet_counters.value + 1
    returning value into n;
    insert into kots (tenant_id, outlet_id, order_id, kot_no, station) values (r.tenant_id, r.outlet_id, r.order_id, n, r.station)
    returning id into kot;
    update order_items set status = 'new', kot_id = kot where order_id = r.order_id and station = r.station and status = 'pending';
  end loop;
  -- Anything left (on closed orders) was never sent.
  update order_items set status = 'void', void_reason = 'Approval step removed' where status = 'pending';
end $$;
-- Prices on billed orders that just got items: the API recalculates on the next change; bills already printed keep their total.

alter table outlets drop column qr_order_mode;

-- Desktop PIN lookup: also says whether the match is the outlet's kitchen account, and if the outlet's kitchen screen is on.
drop function if exists auth_user_by_pin(uuid, text);
create function auth_user_by_pin(p_outlet_id uuid, p_pin_lookup text)
returns table (id uuid, tenant_id uuid, role text, is_active boolean, counter_outlet_id uuid, kitchen_outlet_id uuid, kitchen_screen boolean)
language sql stable security definer set search_path = public as $$
  select u.id, u.tenant_id, u.role, u.is_active, u.counter_outlet_id, u.kitchen_outlet_id, o.kitchen_screen
  from users u
  join outlets o on o.id = p_outlet_id and o.tenant_id = u.tenant_id
  where u.pin_lookup = p_pin_lookup
    and (u.role = 'owner'
         or exists (select 1 from user_outlets uo where uo.user_id = u.id and uo.outlet_id = p_outlet_id))
$$;
revoke all on function auth_user_by_pin(uuid, text) from public;
grant execute on function auth_user_by_pin(uuid, text) to ros_app;
