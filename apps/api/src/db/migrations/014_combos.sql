-- Combos and set meals: a dish whose price covers a set of choice groups, e.g.
-- "Thali ₹299 = choose 1 curry + choose 2 breads + Gulab Jamun". A group with one option is a fixed part.
create table menu_combo_groups (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  combo_id    uuid not null,
  name        text not null check (length(name) between 1 and 60),
  min_choose  int not null default 1 check (min_choose between 0 and 10),
  max_choose  int not null default 1 check (max_choose between 1 and 10 and max_choose >= min_choose),
  sort_order  int not null default 0,
  unique (tenant_id, id),
  foreign key (tenant_id, combo_id) references menu_items (tenant_id, id) on delete cascade
);
create index menu_combo_groups_combo_idx on menu_combo_groups (combo_id);

create table menu_combo_options (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  group_id     uuid not null,
  item_id      uuid not null,
  -- Charged on top of the combo price when picked (e.g. +₹40 for the premium curry).
  extra_price  numeric(10,2) not null default 0 check (extra_price >= 0),
  sort_order   int not null default 0,
  unique (group_id, item_id),
  foreign key (tenant_id, group_id) references menu_combo_groups (tenant_id, id) on delete cascade,
  foreign key (tenant_id, item_id) references menu_items (tenant_id, id) on delete cascade
);
create index menu_combo_options_item_idx on menu_combo_options (item_id);

alter table menu_items add column is_combo boolean not null default false;

alter table menu_combo_groups enable row level security;
alter table menu_combo_groups force row level security;
create policy menu_combo_groups_isolation on menu_combo_groups
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());
alter table menu_combo_options enable row level security;
alter table menu_combo_options force row level security;
create policy menu_combo_options_isolation on menu_combo_options
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

-- What was in a combo line, frozen at order time for the kitchen ticket and the bill:
-- [{ "group": "Curry", "item_id": "...", "name": "Dal Makhani", "extra": 0, "food_type": "veg" }]
alter table order_items add column combo jsonb not null default '[]'::jsonb;
