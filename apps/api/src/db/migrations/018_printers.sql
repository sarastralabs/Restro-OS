-- Thermal printers (ESC/POS) per outlet, and the print queue the desktop app works through.
--
-- A printer is reached one of two ways:
--   network: raw ESC/POS over TCP (usually port 9100). Any desktop computer at the outlet can drive it,
--            unless it is tied to one computer.
--   system:  a printer installed on one computer (USB or Bluetooth, with its driver); only that computer prints to it.
-- KOTs go to the printers covering their kitchen station; bills go to the outlet's bill printers.
-- Every print is a job. The ESC/POS bytes are built by the API when the job is created, so a ticket prints as it was.

create table printers (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  outlet_id     uuid not null,
  name          text not null check (char_length(name) between 1 and 60),
  connection    text not null check (connection in ('network', 'system')),
  host          text check (host is null or host ~ '^[A-Za-z0-9.-]{1,253}$'),
  port          int not null default 9100 check (port between 1 and 65535),
  system_name   text check (system_name is null or char_length(system_name) between 1 and 200),
  -- The desktop computer that prints to it: required for a system printer; optional for a network printer.
  device_id     uuid references desktop_devices (id) on delete cascade,
  paper_width   int not null default 80 check (paper_width in (58, 80)),
  -- Kitchen stations whose KOTs print here (e.g. kitchen, tandoor, bar).
  stations      text[] not null default '{}',
  prints_bills  boolean not null default false,
  copies        int not null default 1 check (copies between 1 and 3),
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  check (connection <> 'network' or host is not null),
  check (connection <> 'system' or (system_name is not null and device_id is not null))
);
create index printers_outlet_idx on printers (outlet_id);

create table print_jobs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  outlet_id   uuid not null,
  printer_id  uuid not null,
  kind        text not null check (kind in ('kot', 'void', 'bill', 'test')),
  -- The KOT (kot, void) or order (bill) printed.
  ref_id      uuid,
  title       text not null,
  data        bytea not null,
  status      text not null default 'pending' check (status in ('pending', 'printing', 'done', 'failed')),
  attempts    int not null default 0,
  error       text,
  claimed_by  uuid,
  claimed_at  timestamptz,
  printed_at  timestamptz,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, printer_id) references printers (tenant_id, id) on delete cascade
);
create index print_jobs_queue_idx on print_jobs (printer_id, created_at) where status in ('pending', 'printing');
create index print_jobs_outlet_idx on print_jobs (outlet_id, created_at desc);

-- What each desktop computer reports: the printers installed on it, and when its print agent last checked in.
alter table desktop_devices
  add column system_printers jsonb not null default '[]'::jsonb,
  add column agent_seen_at   timestamptz;

do $$
declare t text;
begin
  foreach t in array array['printers', 'print_jobs']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I using (app_is_super() or tenant_id = app_tenant())
                    with check (app_is_super() or tenant_id = app_tenant())', t || '_isolation', t);
  end loop;
end $$;
