-- Dish photos (stored in the database, ≤ 600 KB, PNG/JPEG/WebP checked by the API) and allergen / diet tags.
alter table menu_items
  add column photo bytea check (octet_length(photo) <= 600000),
  add column photo_mime text check (photo_mime in ('image/png', 'image/jpeg', 'image/webp')),
  add column photo_version int not null default 0,
  add column allergens text[] not null default '{}'
    check (allergens <@ array['nuts','peanuts','dairy','gluten','egg','soy','shellfish','sesame','mustard']::text[]),
  add column diet_tags text[] not null default '{}'
    check (diet_tags <@ array['jain','vegan','chefs_special','new']::text[]),
  add column spice_level smallint not null default 0 check (spice_level between 0 and 3),
  add constraint menu_items_photo_pair check ((photo is null) = (photo_mime is null));

-- Guests load dish photos without a session. Only for active restaurants.
create or replace function public_menu_photo(p_item_id uuid)
returns table (photo bytea, photo_mime text)
language sql stable security definer set search_path = public as $$
  select mi.photo, mi.photo_mime
    from menu_items mi join tenants t on t.id = mi.tenant_id
   where mi.id = p_item_id and mi.photo is not null and t.status = 'active'
$$;
revoke all on function public_menu_photo(uuid) from public;
