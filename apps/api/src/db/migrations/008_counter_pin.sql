-- Each outlet's counter has one PIN, set by the owner; it signs in the desktop app at that outlet.
-- The counter is a cashier-role account tied to the outlet (one per outlet), not a person.
alter table users add column counter_outlet_id uuid references outlets(id) on delete cascade;
create unique index users_counter_outlet_uq on users (counter_outlet_id) where counter_outlet_id is not null;
alter table users add constraint users_counter_is_cashier check (counter_outlet_id is null or role = 'cashier');

-- Kitchen display is not used for now: off in every plan (Super Admin can switch it back on per plan or restaurant).
update plans set features = features || '{"kitchen_display": false}'::jsonb;
