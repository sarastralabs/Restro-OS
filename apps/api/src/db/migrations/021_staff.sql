-- Staff management: rosters, clock in/out with PIN, leave, tip pooling and payroll settings.

-- Pay and payroll per person (optional: without a rate, payroll shows hours only).
alter table users add column hourly_rate numeric(10,2) check (hourly_rate is null or hourly_rate >= 0);

-- Per restaurant: when overtime starts and how it is paid, and how tips are shared.
create table staff_settings (
  tenant_id            uuid primary key references tenants (id) on delete cascade,
  overtime_after_hours numeric(4,2) not null default 9 check (overtime_after_hours between 1 and 24),
  overtime_multiplier  numeric(4,2) not null default 2 check (overtime_multiplier between 1 and 5),
  -- Share of the tip pool per hour worked, by role. 0 = the role does not share in tips.
  tip_weights          jsonb not null default '{"waiter": 1, "cashier": 0.5, "kitchen": 0.5, "manager": 0}'::jsonb,
  updated_at           timestamptz not null default now()
);

-- Roster: planned shifts. A shift that ends at or before it starts runs past midnight.
create table shifts (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  outlet_id   uuid not null,
  user_id     uuid not null,
  day         date not null,
  starts      time not null,
  ends        time not null,
  note        text check (char_length(note) <= 100),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
);
create index shifts_outlet_day_idx on shifts (outlet_id, day);
create index shifts_user_day_idx on shifts (user_id, day);

-- Attendance: one row per clock-in. At most one open (not clocked out) per person.
create table time_entries (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  outlet_id     uuid not null,
  user_id       uuid not null,
  clock_in      timestamptz not null,
  clock_out     timestamptz,
  source        text not null check (source in ('pin', 'manual')),
  -- Manual entries and corrections are noted and attributed.
  note          text check (char_length(note) <= 200),
  edited_by     uuid,
  edited_at     timestamptz,
  created_at    timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
  check (clock_out is null or clock_out > clock_in),
  check (clock_out is null or clock_out - clock_in <= interval '24 hours')
);
create unique index time_entries_one_open on time_entries (user_id) where clock_out is null;
create index time_entries_outlet_idx on time_entries (outlet_id, clock_in desc);

create table leave_requests (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null,
  user_id       uuid not null,
  kind          text not null check (kind in ('casual', 'sick', 'earned', 'unpaid')),
  from_day      date not null,
  to_day        date not null,
  half_day      boolean not null default false,
  reason        text check (char_length(reason) <= 300),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text check (char_length(decision_note) <= 300),
  created_by    uuid,
  created_at    timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
  check (to_day >= from_day),
  check (to_day - from_day <= 60),
  check (not half_day or from_day = to_day)
);
create index leave_requests_user_idx on leave_requests (user_id, from_day);

-- Tip pools: an outlet's tips for a period, shared by weighted hours worked. Finalised pools are locked.
create table tip_pools (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  outlet_id    uuid not null,
  from_day     date not null,
  to_day       date not null,
  total        numeric(12,2) not null,
  weights      jsonb not null,
  finalized_by uuid,
  created_at   timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  check (to_day >= from_day)
);
create index tip_pools_outlet_idx on tip_pools (outlet_id, from_day);

create table tip_pool_shares (
  pool_id   uuid not null,
  tenant_id uuid not null,
  user_id   uuid not null,
  role      text not null,
  hours     numeric(8,2) not null,
  weight    numeric(4,2) not null,
  amount    numeric(12,2) not null,
  primary key (pool_id, user_id),
  foreign key (tenant_id, pool_id) references tip_pools (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['staff_settings', 'shifts', 'time_entries', 'leave_requests', 'tip_pools', 'tip_pool_shares']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I using (app_is_super() or tenant_id = app_tenant())
                    with check (app_is_super() or tenant_id = app_tenant())', t || '_isolation', t);
  end loop;
end $$;

-- Staff management is included in every existing plan (a switch the Super Admin can turn off).
update plans set features = features || '{"staff": true}'::jsonb;
