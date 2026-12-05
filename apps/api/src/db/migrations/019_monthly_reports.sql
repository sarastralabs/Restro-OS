-- Monthly report by email: per restaurant, whether it is sent and to whom, and a log of every send.
-- The automatic send for a month is claimed once (unique per restaurant and month), so two API processes
-- never email the same report twice.

create table report_settings (
  tenant_id      uuid primary key references tenants (id) on delete cascade,
  monthly_email  boolean not null default false,
  recipients     text[] not null default '{}' check (cardinality(recipients) <= 10),
  updated_by     uuid,
  updated_at     timestamptz not null default now()
);

create table report_deliveries (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants (id) on delete cascade,
  month       text not null check (month ~ '^\d{4}-\d{2}$'),
  trigger     text not null check (trigger in ('auto', 'manual')),
  channel     text not null default 'email' check (channel in ('email')),
  recipients  text[] not null default '{}',
  status      text not null check (status in ('sending', 'sent', 'failed', 'skipped')),
  error       text,
  attempts    int not null default 1,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz
);
create unique index report_deliveries_auto_once on report_deliveries (tenant_id, month) where trigger = 'auto';
create index report_deliveries_tenant_idx on report_deliveries (tenant_id, created_at desc);

do $$
declare t text;
begin
  foreach t in array array['report_settings', 'report_deliveries']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I using (app_is_super() or tenant_id = app_tenant())
                    with check (app_is_super() or tenant_id = app_tenant())', t || '_isolation', t);
  end loop;
end $$;
