-- Day close: business days per outlet, cashier shifts with cash counts, and cash-in / cash-out entries.
-- One business day is open per outlet at a time. It opens automatically with the first order
-- and stays open (even past midnight) until someone closes it.

create table business_days (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  outlet_id       uuid not null,
  day             date not null,
  status          text not null default 'open' check (status in ('open', 'closed')),
  opening_float   numeric(12,2) not null default 0 check (opening_float >= 0),
  opened_at       timestamptz not null default now(),
  opened_by       uuid,
  closed_at       timestamptz,
  closed_by       uuid,
  -- Per payment method, filled in when the day is closed: { "cash": 1200, "upi": 800, "card": 300, "online": 0 }
  expected        jsonb not null default '{}'::jsonb,
  counted         jsonb not null default '{}'::jsonb,
  cash_expected   numeric(12,2),
  cash_counted    numeric(12,2),
  cash_difference numeric(12,2),
  notes           text,
  reopened_count  int not null default 0,
  unique (outlet_id, day),
  unique (tenant_id, id),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  check ((status = 'closed') = (closed_at is not null))
);
-- At most one open business day per outlet.
create unique index business_days_one_open on business_days (outlet_id) where status = 'open';
create index business_days_outlet_idx on business_days (outlet_id, day desc);

-- A cashier's shift at the counter. Handover counts the cash, ends the shift and starts the next one.
create table cash_shifts (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  outlet_id      uuid not null,
  business_day_id uuid not null,
  cashier_name   text not null check (char_length(cashier_name) between 1 and 80),
  opening_float  numeric(12,2) not null default 0 check (opening_float >= 0),
  started_at     timestamptz not null default now(),
  started_by     uuid,
  ended_at       timestamptz,
  ended_by       uuid,
  expected_cash  numeric(12,2),
  counted_cash   numeric(12,2),
  difference     numeric(12,2),
  handed_over_to text,
  notes          text,
  unique (tenant_id, id),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, business_day_id) references business_days (tenant_id, id) on delete cascade,
  check ((ended_at is null) = (counted_cash is null))
);
-- At most one running shift per business day.
create unique index cash_shifts_one_open on cash_shifts (business_day_id) where ended_at is null;

-- Cash moved in or out of the drawer outside of sales (petty cash, a bank drop, change top-up).
create table cash_entries (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  outlet_id       uuid not null,
  business_day_id uuid not null,
  shift_id        uuid,
  kind            text not null check (kind in ('in', 'out')),
  amount          numeric(12,2) not null check (amount > 0),
  reason          text not null check (char_length(reason) between 2 and 200),
  created_by      uuid,
  created_at      timestamptz not null default now(),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, business_day_id) references business_days (tenant_id, id) on delete cascade,
  foreign key (tenant_id, shift_id) references cash_shifts (tenant_id, id) on delete set null (shift_id)
);
create index cash_entries_day_idx on cash_entries (business_day_id, created_at);

-- Row-Level Security, same pattern as every other tenant table.
do $$
declare t text;
begin
  foreach t in array array['business_days', 'cash_shifts', 'cash_entries']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I using (app_is_super() or tenant_id = app_tenant())
                    with check (app_is_super() or tenant_id = app_tenant())', t || '_isolation', t);
  end loop;
end $$;

-- Existing orders: every past date becomes a closed business day, so recorded history is never blocked.
-- Today's date (in each outlet's timezone) is left alone; it opens automatically with the next order.
insert into business_days (tenant_id, outlet_id, day, status, opened_at, closed_at)
select o.tenant_id, o.outlet_id, o.business_day, 'closed',
       min(o.created_at), coalesce(max(o.closed_at), max(o.created_at))
  from orders o
  join outlets ot on ot.id = o.outlet_id
 where o.business_day < (now() at time zone ot.timezone)::date
 group by o.tenant_id, o.outlet_id, o.business_day
on conflict (outlet_id, day) do nothing;

-- Day close is included in every existing plan (it is a switch the Super Admin can turn off).
update plans set features = features || '{"day_close": true}'::jsonb;
