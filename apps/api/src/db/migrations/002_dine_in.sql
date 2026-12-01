-- Phase 1: menu, tables + QR, orders, KOTs, payments, service requests.
-- Prices are stored exclusive of GST; tax is computed per line from tax_rate.

alter table outlets
  add column service_charge_pct numeric(5,2) not null default 0 check (service_charge_pct between 0 and 20),
  add column qr_order_mode text not null default 'approve' check (qr_order_mode in ('auto', 'approve'));

-- Menu ------------------------------------------------------------------------------
create table menu_categories (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references tenants(id) on delete cascade,
  name       text not null,
  sort_order int not null default 0,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id)
);

create table menu_items (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  category_id uuid not null,
  name        text not null,
  description text,
  price       numeric(10,2) not null check (price >= 0),
  tax_rate    numeric(5,2) not null default 5 check (tax_rate in (0, 5, 12, 18, 28)),
  food_type   text not null default 'veg' check (food_type in ('veg', 'non_veg', 'egg')),
  station     text not null default 'kitchen' check (station ~ '^[a-z][a-z_]{1,20}$'),
  image_url   text,
  is_active   boolean not null default true,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, category_id) references menu_categories (tenant_id, id) on delete cascade
);
create index menu_items_category_idx on menu_items (category_id);
create trigger menu_items_touch before update on menu_items for each row execute function touch_updated_at();

-- Variants (Half / Full) replace the base price when present.
create table menu_item_variants (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null,
  item_id    uuid not null,
  name       text not null,
  price      numeric(10,2) not null check (price >= 0),
  sort_order int not null default 0,
  unique (tenant_id, id),
  foreign key (tenant_id, item_id) references menu_items (tenant_id, id) on delete cascade
);

-- Add-ons (extra cheese) are added on top.
create table menu_item_addons (
  id        uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  item_id   uuid not null,
  name      text not null,
  price     numeric(10,2) not null check (price >= 0),
  unique (tenant_id, id),
  foreign key (tenant_id, item_id) references menu_items (tenant_id, id) on delete cascade
);

-- Per-outlet stock-outs and price overrides.
create table outlet_items (
  tenant_id      uuid not null,
  outlet_id      uuid not null,
  item_id        uuid not null,
  is_available   boolean not null default true,
  price_override numeric(10,2) check (price_override >= 0),
  primary key (outlet_id, item_id),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, item_id) references menu_items (tenant_id, id) on delete cascade
);

-- Tables + QR -----------------------------------------------------------------------
create table dining_tables (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null,
  outlet_id  uuid not null,
  name       text not null,
  area       text not null default 'Main',
  seats      int not null default 4 check (seats between 1 and 50),
  qr_token   text not null unique default encode(gen_random_bytes(12), 'hex'),
  is_active  boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (outlet_id, name),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade
);

-- Orders ----------------------------------------------------------------------------
-- Running numbers per outlet per business day (order #, KOT #).
create table outlet_counters (
  tenant_id uuid not null,
  outlet_id uuid not null,
  day       date not null,
  kind      text not null check (kind in ('order', 'kot', 'invoice')),
  value     int not null default 0,
  primary key (outlet_id, day, kind),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade
);

create table orders (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  outlet_id      uuid not null,
  order_no       int not null,
  business_day   date not null,
  type           text not null check (type in ('dine_in', 'takeaway', 'delivery')),
  source         text not null check (source in ('pos', 'waiter', 'qr')),
  table_id       uuid,
  status         text not null default 'open' check (status in ('open', 'billed', 'paid', 'cancelled')),
  guests         int,
  customer_name  text,
  customer_phone text,
  notes          text,
  waiter_id      uuid,
  created_by     uuid,
  discount_pct   numeric(5,2) not null default 0 check (discount_pct between 0 and 100),
  discount_reason text,
  invoice_no     text,
  subtotal       numeric(12,2) not null default 0,
  discount       numeric(12,2) not null default 0,
  service_charge numeric(12,2) not null default 0,
  tax_total      numeric(12,2) not null default 0,
  round_off      numeric(6,2) not null default 0,
  total          numeric(12,2) not null default 0,
  paid_total     numeric(12,2) not null default 0,
  tip_total      numeric(12,2) not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  billed_at      timestamptz,
  closed_at      timestamptz,
  unique (tenant_id, id),
  unique (outlet_id, business_day, order_no),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, table_id) references dining_tables (tenant_id, id) on delete set null (table_id)
);
create index orders_outlet_status_idx on orders (outlet_id, status);
create index orders_outlet_day_idx on orders (outlet_id, business_day);
-- At most one running order per table.
create unique index orders_one_open_per_table on orders (table_id) where status in ('open', 'billed') and table_id is not null;
create trigger orders_touch before update on orders for each row execute function touch_updated_at();

create table kots (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null,
  outlet_id  uuid not null,
  order_id   uuid not null,
  kot_no     int not null,
  station    text not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id) references orders (tenant_id, id) on delete cascade
);
create index kots_outlet_idx on kots (outlet_id, created_at desc);

-- Line status: pending (QR order waiting for staff approval) -> new (sent to kitchen on a KOT)
-- -> preparing -> ready -> served; or void.
create table order_items (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  order_id     uuid not null,
  item_id      uuid,
  variant_id   uuid,
  name         text not null,
  variant_name text,
  addons       jsonb not null default '[]'::jsonb,
  qty          int not null check (qty between 1 and 99),
  unit_price   numeric(10,2) not null,
  tax_rate     numeric(5,2) not null,
  station      text not null,
  food_type    text,
  notes        text,
  status       text not null default 'new' check (status in ('pending', 'new', 'preparing', 'ready', 'served', 'void')),
  kot_id       uuid,
  added_by     uuid,
  source       text not null default 'pos',
  void_reason  text,
  voided_by    uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (tenant_id, order_id) references orders (tenant_id, id) on delete cascade,
  foreign key (tenant_id, kot_id) references kots (tenant_id, id) on delete set null (kot_id)
);
create index order_items_order_idx on order_items (order_id);
create index order_items_kot_idx on order_items (kot_id);
create trigger order_items_touch before update on order_items for each row execute function touch_updated_at();

create table payments (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null,
  outlet_id         uuid not null,
  order_id          uuid not null,
  method            text not null check (method in ('cash', 'upi', 'card', 'online')),
  amount            numeric(12,2) not null check (amount > 0),
  tip               numeric(12,2) not null default 0 check (tip >= 0),
  status            text not null default 'captured' check (status in ('pending', 'captured', 'failed')),
  reference         text,
  provider_order_id text,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  foreign key (tenant_id, order_id) references orders (tenant_id, id) on delete cascade
);
create index payments_order_idx on payments (order_id);
create unique index payments_provider_order_uq on payments (provider_order_id) where provider_order_id is not null;

create table service_requests (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  outlet_id   uuid not null,
  table_id    uuid not null,
  type        text not null check (type in ('call_waiter', 'bill', 'water')),
  status      text not null default 'open' check (status in ('open', 'done')),
  created_at  timestamptz not null default now(),
  resolved_by uuid,
  resolved_at timestamptz,
  foreign key (tenant_id, table_id) references dining_tables (tenant_id, id) on delete cascade
);
create index service_requests_open_idx on service_requests (outlet_id) where status = 'open';

-- RLS on every new table -------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['menu_categories', 'menu_items', 'menu_item_variants', 'menu_item_addons', 'outlet_items',
                           'dining_tables', 'outlet_counters', 'orders', 'kots', 'order_items', 'payments', 'service_requests']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I using (app_is_super() or tenant_id = app_tenant())
                    with check (app_is_super() or tenant_id = app_tenant())', t || '_isolation', t);
  end loop;
end $$;

-- Guests scanning a table QR have no account: this resolves the QR to its tenant/outlet/table.
create or replace function public_table_by_token(p_token text)
returns table (table_id uuid, tenant_id uuid, outlet_id uuid)
language sql stable security definer set search_path = public as $$
  select dt.id, dt.tenant_id, dt.outlet_id
  from dining_tables dt
  join outlets o on o.id = dt.outlet_id and o.is_active
  join tenants t on t.id = dt.tenant_id and t.status = 'active'
  where dt.qr_token = p_token and dt.is_active
$$;
revoke all on function public_table_by_token(text) from public;
