-- Online payments: each restaurant connects its own Razorpay account.
-- Secrets are encrypted by the API (AES-256-GCM) before they reach the database.

create table tenant_payment_settings (
  tenant_id          uuid primary key references tenants(id) on delete cascade,
  provider           text not null default 'razorpay' check (provider in ('razorpay')),
  key_id             text not null check (key_id ~ '^rzp_(test|live)_[A-Za-z0-9]{6,40}$'),
  key_secret_enc     text not null,
  webhook_secret_enc text,
  is_enabled         boolean not null default true,
  updated_at         timestamptz not null default now(),
  updated_by         uuid
);

alter table tenant_payment_settings enable row level security;
alter table tenant_payment_settings force row level security;
create policy tenant_payment_settings_isolation on tenant_payment_settings
  using (app_is_super() or tenant_id = app_tenant())
  with check (app_is_super() or tenant_id = app_tenant());

alter table payments
  add column provider_payment_id text,
  add column source text not null default 'pos' check (source in ('pos', 'qr')),
  add column failure_reason text,
  add column captured_at timestamptz;
create unique index payments_provider_payment_uq on payments (provider_payment_id) where provider_payment_id is not null;

-- Webhooks arrive with no session: this finds the tenant that owns a Razorpay order.
create or replace function payment_tenant_by_provider_order(p_provider_order_id text)
returns uuid
language sql stable security definer set search_path = public as $$
  select tenant_id from payments where provider_order_id = p_provider_order_id
$$;
revoke all on function payment_tenant_by_provider_order(text) from public;
