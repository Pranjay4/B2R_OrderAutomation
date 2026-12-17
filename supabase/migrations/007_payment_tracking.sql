-- 007: Payment tracking foundation.
-- Safe to run more than once: every statement checks for what already exists.
-- If an earlier version of this file was already run, running this version again
-- also replaces the broken functions with the fixed ones.

create extension if not exists "pgcrypto" with schema extensions;

do $$ begin
  create type public.payment_method as enum ('upi', 'cash', 'bank_transfer', 'credit', 'payment_on_delivery', 'cheque');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.payment_status as enum ('awaiting_confirmation', 'verified', 'disputed', 'rejected', 'cancelled', 'reversed');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.cheque_status as enum ('issued', 'received', 'deposited', 'awaiting_clearance', 'cleared', 'bounced', 'cancelled');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.payment_party as enum ('retailer', 'distributor');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.dispute_status as enum ('open', 'resolved');
exception when duplicate_object then null; end $$;

alter table public.orders
  add column if not exists credit_due_date date,
  add column if not exists delivery_confirmed_at timestamptz,
  add column if not exists delivery_confirmed_by uuid references auth.users(id);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  method public.payment_method not null,
  status public.payment_status not null default 'awaiting_confirmation',
  submitted_by public.payment_party not null,
  claimed_amount numeric(12,2) not null check (claimed_amount > 0),
  acknowledged_amount numeric(12,2),
  submitted_by_user uuid references auth.users(id),
  acknowledged_by uuid references auth.users(id),
  transaction_reference text,
  duplicate_reference_flag boolean not null default false,
  sending_bank text,
  receiving_bank text,
  transfer_date date,
  cash_handed_at timestamptz,
  cheque_number text,
  cheque_bank text,
  cheque_date date,
  cheque_received_at timestamptz,
  cheque_deposited_at timestamptz,
  cheque_status public.cheque_status,
  credit_due_date date,
  notes text,
  idempotency_key uuid not null,
  submitted_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  verified_at timestamptz,
  rejected_at timestamptz,
  created_at timestamptz not null default now(),
  constraint payments_amount_match check (
    acknowledged_amount is null or acknowledged_amount >= 0
  ),
  constraint payments_cheque_fields check (
    (method = 'cheque' and cheque_number is not null and cheque_bank is not null and cheque_date is not null)
    or method <> 'cheque'
  ),
  constraint payments_reference_fields check (
    (method in ('upi', 'bank_transfer') and transaction_reference is not null)
    or method not in ('upi', 'bank_transfer')
  ),
  constraint payments_cheque_status_method check (
    (method = 'cheque' and cheque_status is not null) or method <> 'cheque'
  ),
  unique (order_id, idempotency_key)
);

-- A dispute can settle at 0 (nothing was actually received), so allow 0 here.
alter table public.payments drop constraint if exists payments_amount_match;
alter table public.payments add constraint payments_amount_match
  check (acknowledged_amount is null or acknowledged_amount >= 0);

create index if not exists payments_order_created_idx on public.payments(order_id, created_at desc);
create index if not exists payments_status_idx on public.payments(status, created_at desc);
create index if not exists payments_reference_idx on public.payments(method, transaction_reference)
  where transaction_reference is not null;

create table if not exists public.payment_evidence (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments(id) on delete restrict,
  storage_path text not null unique,
  original_filename text not null,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'application/pdf')),
  file_size integer not null check (file_size > 0 and file_size <= 10485760),
  uploaded_by public.payment_party not null,
  uploaded_by_user uuid references auth.users(id),
  uploaded_at timestamptz not null default now()
);

create index if not exists payment_evidence_payment_idx on public.payment_evidence(payment_id, uploaded_at);

create table if not exists public.payment_disputes (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments(id) on delete restrict,
  status public.dispute_status not null default 'open',
  raised_by public.payment_party not null,
  reason text not null check (length(trim(reason)) between 1 and 2000),
  claimed_amount numeric(12,2) not null check (claimed_amount > 0),
  acknowledged_amount numeric(12,2),
  resolution text,
  resolved_by uuid references auth.users(id),
  raised_at timestamptz not null default now(),
  resolved_at timestamptz,
  constraint payment_disputes_resolution_check check (
    (status = 'open' and resolution is null and resolved_by is null and resolved_at is null)
    or (status = 'resolved' and length(trim(coalesce(resolution, ''))) between 1 and 2000 and resolved_by is not null and resolved_at is not null)
  )
);

create index if not exists payment_disputes_status_idx on public.payment_disputes(status, raised_at desc);
create index if not exists payment_disputes_payment_idx on public.payment_disputes(payment_id);

create table if not exists public.credit_obligations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  approved_amount numeric(12,2) not null check (approved_amount > 0),
  due_date date not null,
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default now(),
  notes text,
  unique (order_id)
);

create table if not exists public.payment_audit_logs (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid references public.payments(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete restrict,
  event_type text not null check (length(trim(event_type)) > 0),
  actor_party public.payment_party,
  actor_user uuid references auth.users(id),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists payment_audit_order_created_idx on public.payment_audit_logs(order_id, created_at);

create table if not exists public.payment_notifications (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid references public.payments(id) on delete restrict,
  order_id uuid not null references public.orders(id) on delete restrict,
  recipient_party public.payment_party not null,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists payment_notifications_recipient_idx
  on public.payment_notifications(recipient_party, read_at, created_at desc);

create table if not exists public.order_access_tokens (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null default (now() + interval '90 days'),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index if not exists order_access_tokens_order_idx on public.order_access_tokens(order_id, expires_at);

alter table public.order_access_tokens enable row level security;
alter table public.payments enable row level security;
alter table public.payment_evidence enable row level security;
alter table public.payment_disputes enable row level security;
alter table public.credit_obligations enable row level security;
alter table public.payment_audit_logs enable row level security;
alter table public.payment_notifications enable row level security;

drop policy if exists "owner manages order access tokens" on public.order_access_tokens;
create policy "owner manages order access tokens" on public.order_access_tokens
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists "owner manages payments" on public.payments;
create policy "owner manages payments" on public.payments
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists "owner manages payment evidence" on public.payment_evidence;
create policy "owner manages payment evidence" on public.payment_evidence
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists "owner manages payment disputes" on public.payment_disputes;
create policy "owner manages payment disputes" on public.payment_disputes
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists "owner manages credit obligations" on public.credit_obligations;
create policy "owner manages credit obligations" on public.credit_obligations
  for all to authenticated using (public.is_owner()) with check (public.is_owner());
drop policy if exists "owner reads payment audit" on public.payment_audit_logs;
create policy "owner reads payment audit" on public.payment_audit_logs
  for select to authenticated using (public.is_owner());
drop policy if exists "owner manages payment notifications" on public.payment_notifications;
create policy "owner manages payment notifications" on public.payment_notifications
  for all to authenticated using (public.is_owner()) with check (public.is_owner());

insert into storage.buckets (id, name, public)
values ('payment-evidence', 'payment-evidence', false)
on conflict (id) do update set public = false;

drop policy if exists "owner reads payment evidence objects" on storage.objects;
create policy "owner reads payment evidence objects"
on storage.objects for select to authenticated
using (bucket_id = 'payment-evidence' and public.is_owner());
drop policy if exists "owner uploads payment evidence objects" on storage.objects;
create policy "owner uploads payment evidence objects"
on storage.objects for insert to authenticated
with check (bucket_id = 'payment-evidence' and public.is_owner());

-- The earlier version of this file created a view that ignored row security,
-- so anyone could read every order's totals. 009 replaces it with order_balances.
drop view if exists public.order_payment_summary;

create or replace function public.payment_order_total(p_order_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum(round(effective_price * quantity, 2)), 0)::numeric(12,2)
  from public.order_items
  where order_id = p_order_id;
$$;

-- digest() lives in the "extensions" schema on Supabase, so it must be on the search_path.
create or replace function public.issue_order_access_token(p_order_id uuid, p_idempotency_key text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not exists (select 1 from public.orders where id = p_order_id and idempotency_key = p_idempotency_key) then
    raise exception using errcode = '42501', message = 'Order access could not be established.';
  end if;
  insert into public.order_access_tokens(order_id, token_hash)
  values (p_order_id, encode(digest(v_token, 'sha256'), 'hex'));
  return v_token;
end;
$$;

create or replace function public.submit_retailer_payment_claim(
  p_access_token text,
  p_method public.payment_method,
  p_claimed_amount numeric,
  p_idempotency_key uuid,
  p_transaction_reference text default null
)
returns public.payments
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_order_id uuid;
  v_payment public.payments;
begin
  select order_id into v_order_id
  from public.order_access_tokens
  where token_hash = encode(digest(p_access_token, 'sha256'), 'hex')
    and expires_at > now() and revoked_at is null;
  if v_order_id is null then raise exception using errcode = '42501', message = 'Order access token is invalid or expired.'; end if;
  if p_method not in ('upi', 'cash', 'bank_transfer') then
    raise exception using errcode = '22023', message = 'Sign in with your phone number to record cheque payments.';
  end if;
  if p_claimed_amount is null or p_claimed_amount <= 0 then raise exception using errcode = '22023', message = 'Claimed amount must be positive.'; end if;
  select * into v_payment from public.payments where order_id = v_order_id and idempotency_key = p_idempotency_key;
  if found then return v_payment; end if;
  insert into public.payments(order_id, method, submitted_by, claimed_amount, transaction_reference, idempotency_key)
  values (v_order_id, p_method, 'retailer', p_claimed_amount, nullif(trim(p_transaction_reference), ''), p_idempotency_key)
  returning * into v_payment;
  insert into public.payment_audit_logs(payment_id, order_id, event_type, actor_party, details)
    values (v_payment.id, v_order_id, 'payment_submitted', 'retailer', jsonb_build_object('method', p_method, 'amount', p_claimed_amount));
  insert into public.payment_notifications(payment_id, order_id, recipient_party, event_type)
    values (v_payment.id, v_order_id, 'distributor', 'payment_submitted');
  return v_payment;
end;
$$;

create or replace function public.verify_payment(
  p_payment_id uuid,
  p_acknowledged_amount numeric,
  p_notes text default null
)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments;
begin
  if not public.is_owner() then raise exception using errcode = '42501', message = 'Only an authorized distributor can acknowledge payments.'; end if;
  select * into v_payment from public.payments where id = p_payment_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'Payment not found.'; end if;
  if v_payment.status <> 'awaiting_confirmation' then raise exception using errcode = '22023', message = 'Only pending payments can be acknowledged.'; end if;
  if p_acknowledged_amount is null or p_acknowledged_amount <= 0 then raise exception using errcode = '22023', message = 'Acknowledged amount must be positive.'; end if;
  if p_acknowledged_amount <> v_payment.claimed_amount then
    update public.payments set status = 'disputed', acknowledged_amount = p_acknowledged_amount, acknowledged_by = auth.uid(), acknowledged_at = now(), notes = coalesce(p_notes, notes) where id = p_payment_id returning * into v_payment;
    insert into public.payment_disputes(payment_id, raised_by, reason, claimed_amount, acknowledged_amount)
      values (v_payment.id, 'distributor', coalesce(nullif(trim(p_notes), ''), 'Amount received differs from the amount claimed.'), v_payment.claimed_amount, p_acknowledged_amount);
    insert into public.payment_audit_logs(payment_id, order_id, event_type, actor_party, actor_user, details)
      values (v_payment.id, v_payment.order_id, 'payment_disputed', 'distributor', auth.uid(), jsonb_build_object('claimed_amount', v_payment.claimed_amount, 'acknowledged_amount', p_acknowledged_amount));
    insert into public.payment_notifications(payment_id, order_id, recipient_party, event_type, payload)
      values (v_payment.id, v_payment.order_id, 'retailer', 'payment_disputed', jsonb_build_object('acknowledged_amount', p_acknowledged_amount));
    return v_payment;
  end if;
  if v_payment.method = 'cheque' and v_payment.cheque_status <> 'cleared' then
    raise exception using errcode = '22023', message = 'A cheque is verified only after it has cleared.';
  end if;
  update public.payments
    set status = 'verified', acknowledged_amount = p_acknowledged_amount, acknowledged_by = auth.uid(),
        acknowledged_at = now(), verified_at = now(), notes = coalesce(p_notes, notes)
    where id = p_payment_id returning * into v_payment;
  insert into public.payment_audit_logs(payment_id, order_id, event_type, actor_party, actor_user, details)
    values (v_payment.id, v_payment.order_id, 'payment_verified', 'distributor', auth.uid(), jsonb_build_object('amount', p_acknowledged_amount));
  insert into public.payment_notifications(payment_id, order_id, recipient_party, event_type, payload)
    values (v_payment.id, v_payment.order_id, 'retailer', 'payment_verified', jsonb_build_object('amount', p_acknowledged_amount));
  return v_payment;
end;
$$;

create or replace function public.update_cheque_status(
  p_payment_id uuid,
  p_status public.cheque_status,
  p_notes text default null
)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments;
begin
  if not public.is_owner() then raise exception using errcode = '42501', message = 'Only an authorized distributor can update cheque status.'; end if;
  select * into v_payment from public.payments where id = p_payment_id and method = 'cheque' for update;
  if not found then raise exception using errcode = 'P0002', message = 'Cheque payment not found.'; end if;
  if v_payment.cheque_status in ('cleared', 'bounced', 'cancelled') then
    raise exception using errcode = '22023', message = 'A final cheque status cannot be changed.';
  end if;
  update public.payments
    set cheque_status = p_status,
        cheque_received_at = case when p_status = 'received' then coalesce(cheque_received_at, now()) else cheque_received_at end,
        cheque_deposited_at = case when p_status in ('deposited', 'awaiting_clearance') then coalesce(cheque_deposited_at, now()) else cheque_deposited_at end,
        status = case when p_status = 'bounced' then 'reversed'::public.payment_status
                      when p_status = 'cancelled' then 'cancelled'::public.payment_status
                      else status end,
        notes = coalesce(p_notes, notes)
    where id = p_payment_id
    returning * into v_payment;
  insert into public.payment_audit_logs(payment_id, order_id, event_type, actor_party, actor_user, details)
    values (v_payment.id, v_payment.order_id, 'cheque_status_changed', 'distributor', auth.uid(), jsonb_build_object('status', p_status, 'notes', p_notes));
  insert into public.payment_notifications(payment_id, order_id, recipient_party, event_type, payload)
    values (v_payment.id, v_payment.order_id, 'retailer', case when p_status = 'bounced' then 'cheque_bounced' else 'cheque_status_changed' end, jsonb_build_object('status', p_status));
  return v_payment;
end;
$$;

-- On Supabase, new functions are executable by anon and authenticated by default,
-- so "from public" alone is not enough: revoke from anon explicitly as well.
revoke all on function public.payment_order_total(uuid) from public, anon, authenticated;
revoke all on function public.issue_order_access_token(uuid, text) from public;
grant execute on function public.issue_order_access_token(uuid, text) to anon, authenticated;
revoke all on function public.submit_retailer_payment_claim(text, public.payment_method, numeric, uuid, text) from public;
grant execute on function public.submit_retailer_payment_claim(text, public.payment_method, numeric, uuid, text) to anon, authenticated;
revoke all on function public.verify_payment(uuid, numeric, text) from public, anon;
grant execute on function public.verify_payment(uuid, numeric, text) to authenticated;
revoke all on function public.update_cheque_status(uuid, public.cheque_status, text) from public, anon;
grant execute on function public.update_cheque_status(uuid, public.cheque_status, text) to authenticated;
