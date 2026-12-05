-- Offline mode for the desktop counter: each computer keeps a copy of the outlet's menu and takes orders without the
-- internet, printing on its own printers, then uploads them when the connection is back.

-- Each computer has its own offline series per outlet (D1, D2, ...): offline invoice numbers such as
-- BLR-IND/261205/D1-0007 can never clash with the server's or another computer's.
alter table desktop_devices
  add column offline_series int,
  add column offline_pending int not null default 0,
  add column offline_synced_at timestamptz;
create unique index desktop_devices_offline_series_uq on desktop_devices (outlet_id, offline_series) where offline_series is not null;

-- An uploaded offline order remembers where it came from. The same order uploaded twice is recognised by its own id
-- (offline_client_id); its number (offline_ref) is what was printed, and is never reused for another order.
alter table orders
  add column offline_device_id uuid references desktop_devices (id) on delete set null,
  add column offline_client_id uuid,
  add column offline_ref text,
  add column offline_created_at timestamptz,
  -- What the upload found worth a look (e.g. prices that differ from the menu now): shown to managers.
  add column offline_issues jsonb;
create unique index orders_offline_ref_uq on orders (offline_device_id, offline_ref) where offline_ref is not null;
create unique index orders_offline_client_uq on orders (offline_client_id) where offline_client_id is not null;

alter table kots add column offline_ref text;
