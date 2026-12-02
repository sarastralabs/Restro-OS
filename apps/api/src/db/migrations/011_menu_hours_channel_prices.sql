-- Time-based menus: a category can be served only between two times on chosen days (outlet's local time).
--   available_from / available_to: null = all day. If from > to the window runs past midnight (22:00–02:00).
--   available_days: ISO weekdays 1 (Mon) … 7 (Sun); null = every day.
alter table menu_categories
  add column available_from time,
  add column available_to time,
  add column available_days smallint[] check (available_days is null or available_days <@ array[1,2,3,4,5,6,7]::smallint[]),
  add constraint menu_categories_window_check check ((available_from is null) = (available_to is null));

-- Channel prices: a different price for takeaway or delivery. Dine-in uses the normal price.
--   {"takeaway": 260, "delivery": 280}; a missing channel = the normal price.
alter table menu_items add column channel_prices jsonb not null default '{}'::jsonb;
alter table menu_item_variants add column channel_prices jsonb not null default '{}'::jsonb;

-- Is a category being served right now at this outlet?
create or replace function menu_category_open(p_from time, p_to time, p_days smallint[], p_timezone text)
returns boolean
language sql stable as $$
  with now_local as (select (now() at time zone coalesce(p_timezone, 'Asia/Kolkata')) as ts)
  select
    (p_days is null or extract(isodow from ts)::smallint = any(p_days))
    and (
      p_from is null
      or (p_from <= p_to and ts::time >= p_from and ts::time < p_to)
      or (p_from > p_to and (ts::time >= p_from or ts::time < p_to))
    )
  from now_local
$$;
