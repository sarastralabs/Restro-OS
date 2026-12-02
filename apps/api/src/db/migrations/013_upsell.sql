-- Upsell suggestions: "Goes well with …" for a dish, or for every dish in a category.
create table upsell_rules (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references tenants(id) on delete cascade,
  source_type       text not null check (source_type in ('item', 'category')),
  source_id         uuid not null,
  suggested_item_id uuid not null,
  sort_order        int not null default 0,
  created_at        timestamptz not null default now(),
  unique (source_type, source_id, suggested_item_id),
  foreign key (tenant_id, suggested_item_id) references menu_items (tenant_id, id) on delete cascade
);
create index upsell_rules_source_idx on upsell_rules (source_id);

alter table upsell_rules enable row level security;
alter table upsell_rules force row level security;
create policy upsell_rules_isolation on upsell_rules
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

-- Rules pointing at a dish or category that gets deleted go with it.
create or replace function upsell_rules_cleanup() returns trigger language plpgsql as $$
begin
  delete from upsell_rules where source_id = old.id;
  return old;
end $$;
create trigger menu_items_upsell_cleanup after delete on menu_items for each row execute function upsell_rules_cleanup();
create trigger menu_categories_upsell_cleanup after delete on menu_categories for each row execute function upsell_rules_cleanup();

-- An order line added from a suggestion remembers the dish that suggested it (for the upsell report).
alter table order_items add column upsell_of uuid;
