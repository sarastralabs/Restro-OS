-- Guest feedback: after paying, a guest rates food, service and ambience (and may like or dislike the dishes they had)
-- from the table's QR page or the link on their bill. One rating per order, linked to the order, table, waiter and dishes.
-- Low ratings open an alert for the manager.

-- An unguessable link per order: /f/<feedback_token>, printed on the bill.
alter table orders add column feedback_token text;
update orders set feedback_token = encode(gen_random_bytes(10), 'hex') where feedback_token is null;
alter table orders alter column feedback_token set default encode(gen_random_bytes(10), 'hex');
alter table orders alter column feedback_token set not null;
create unique index orders_feedback_token_uq on orders (feedback_token);

-- Per outlet: feedback on/off and the outlet's Google review link (each branch has its own Google listing).
alter table outlets
  add column feedback_enabled  boolean not null default true,
  add column google_review_url text check (google_review_url is null or google_review_url ~ '^https://');

create table feedback (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null,
  outlet_id       uuid not null,
  order_id        uuid not null,
  table_id        uuid,
  waiter_id       uuid,
  food            smallint not null check (food between 1 and 5),
  service         smallint not null check (service between 1 and 5),
  ambience        smallint check (ambience between 1 and 5),
  overall         numeric(3,2) not null,
  comment         text check (char_length(comment) <= 1000),
  guest_name      text check (char_length(guest_name) <= 60),
  guest_phone     text check (char_length(guest_phone) <= 20),
  source          text not null check (source in ('qr', 'receipt')),
  -- Low ratings open an alert; the manager resolves it with a note.
  alert           boolean not null default false,
  alert_status    text check (alert_status in ('open', 'resolved')),
  resolved_by     uuid,
  resolved_at     timestamptz,
  resolution_note text check (char_length(resolution_note) <= 500),
  alert_emailed_at timestamptz,
  google_clicked_at timestamptz,
  created_at      timestamptz not null default now(),
  unique (order_id),
  unique (tenant_id, id),
  foreign key (tenant_id, outlet_id) references outlets (tenant_id, id) on delete cascade,
  foreign key (tenant_id, order_id) references orders (tenant_id, id) on delete cascade,
  check ((alert and alert_status is not null) or (not alert and alert_status is null))
);
create index feedback_outlet_idx on feedback (outlet_id, created_at desc);
create index feedback_open_alerts_idx on feedback (outlet_id) where alert_status = 'open';

-- Dishes the guest liked or didn't.
create table feedback_items (
  feedback_id uuid not null,
  tenant_id   uuid not null,
  item_id     uuid,
  name        text not null,
  liked       boolean not null,
  primary key (feedback_id, name),
  foreign key (tenant_id, feedback_id) references feedback (tenant_id, id) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['feedback', 'feedback_items']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('create policy %I on %I using (app_is_super() or tenant_id = app_tenant())
                    with check (app_is_super() or tenant_id = app_tenant())', t || '_isolation', t);
  end loop;
end $$;

-- Guests are not signed in: the feedback page finds its order through this narrow function, by token only.
create or replace function public_order_by_feedback_token(p_token text)
returns table (order_id uuid, tenant_id uuid, outlet_id uuid)
language sql stable security definer set search_path = public as $$
  select o.id, o.tenant_id, o.outlet_id from orders o where o.feedback_token = p_token;
$$;
revoke all on function public_order_by_feedback_token(text) from public;
grant execute on function public_order_by_feedback_token(text) to ros_app;

-- Guest feedback is included in every existing plan (a switch the Super Admin can turn off).
update plans set features = features || '{"feedback": true}'::jsonb;
