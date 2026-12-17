-- 009: Buyer accounts (phone OTP) and the per-order payment ledger.
-- Run after 001-008. Safe to run more than once.
--
-- How it works:
--   * A buyer signs in with their phone number (Supabase phone OTP). They get a row in
--     public.customers, and any order they place while signed in is linked to them.
--   * For each order, the buyer can say "I paid X by cash / UPI / bank transfer / cheque".
--     That payment stays "awaiting_confirmation" and does NOT reduce what they owe.
--   * The seller (owner) confirms it, disputes it, or records a payment they received.
--     Only confirmed ("verified") payments reduce the amount due.
--   * public.order_balances shows, for each order: total, confirmed, pending, still due,
--     and any credit due date. Buyers see only their own orders; the owner sees all.

-- ---------------------------------------------------------------------------
-- Buyers
-- ---------------------------------------------------------------------------

create table if not exists public.customers (
  id uuid primary key references auth.users(id) on delete cascade,
  phone text not null unique,
  name text check (name is null or length(trim(name)) between 2 and 160),
  business text check (business is null or length(business) <= 160),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.customers enable row level security;

drop policy if exists "customer reads own profile" on public.customers;
create policy "customer reads own profile" on public.customers
  for select to authenticated using (id = auth.uid());
drop policy if exists "owner reads customers" on public.customers;
create policy "owner reads customers" on public.customers
  for select to authenticated using (public.is_owner());

alter table public.orders
  add column if not exists customer_id uuid references public.customers(id) on delete set null;
create index if not exists orders_customer_created_idx on public.orders(customer_id, created_at desc);

-- Creates the caller's customer row if they signed in with a verified phone.
-- Returns their id, or null for anonymous callers, owners and email-only users.
create or replace function public.ensure_customer()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_phone text;
begin
  if v_uid is null or public.is_owner() then
    return null;
  end if;
  if exists (select 1 from public.customers where id = v_uid) then
    return v_uid;
  end if;
  select phone into v_phone
  from auth.users
  where id = v_uid and phone is not null and phone <> '' and phone_confirmed_at is not null;
  if v_phone is null then
    return null;
  end if;
  insert into public.customers(id, phone) values (v_uid, v_phone)
  on conflict (id) do nothing;
  return v_uid;
end;
$$;

create or replace function public.save_my_customer_profile(p_name text, p_business text default null)
returns public.customers
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer public.customers;
begin
  if public.ensure_customer() is null then
    raise exception using errcode = '42501', message = 'Sign in with your phone number first.';
  end if;
  if length(trim(coalesce(p_name, ''))) < 2 or length(p_name) > 160 then
    raise exception using errcode = '22023', message = 'Please enter your name.';
  end if;
  update public.customers
    set name = trim(p_name), business = nullif(trim(coalesce(p_business, '')), ''), updated_at = now()
    where id = auth.uid()
    returning * into v_customer;
  return v_customer;
end;
$$;

-- Links orders to the signed-in buyer automatically. submit_order_request does not
-- need to change, and a caller cannot attach an order to someone else.
create or replace function public.link_order_to_customer()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.customer_id is null then
    new.customer_id := public.ensure_customer();
  end if;
  return new;
end;
$$;

drop trigger if exists orders_link_customer on public.orders;
create trigger orders_link_customer
  before insert on public.orders
  for each row execute function public.link_order_to_customer();

-- True when the signed-in buyer placed this order. security definer avoids RLS recursion.
create or replace function public.owns_order(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1 from public.orders where id = p_order_id and customer_id = auth.uid()
  );
$$;

-- ---------------------------------------------------------------------------
-- What a buyer may read (owner policies from earlier migrations still apply)
-- ---------------------------------------------------------------------------

drop policy if exists "customer reads own orders" on public.orders;
create policy "customer reads own orders" on public.orders
  for select to authenticated using (customer_id = auth.uid());
drop policy if exists "customer reads own order items" on public.order_items;
create policy "customer reads own order items" on public.order_items
  for select to authenticated using (public.owns_order(order_id));
drop policy if exists "customer reads own payments" on public.payments;
create policy "customer reads own payments" on public.payments
  for select to authenticated using (public.owns_order(order_id));
drop policy if exists "customer reads own disputes" on public.payment_disputes;
create policy "customer reads own disputes" on public.payment_disputes
  for select to authenticated using (
    exists (select 1 from public.payments p where p.id = payment_id and public.owns_order(p.order_id))
  );
drop policy if exists "customer reads own credit" on public.credit_obligations;
create policy "customer reads own credit" on public.credit_obligations
  for select to authenticated using (public.owns_order(order_id));
drop policy if exists "customer reads own payment history" on public.payment_audit_logs;
create policy "customer reads own payment history" on public.payment_audit_logs
  for select to authenticated using (public.owns_order(order_id));
drop policy if exists "customer reads own notifications" on public.payment_notifications;
create policy "customer reads own notifications" on public.payment_notifications
  for select to authenticated using (recipient_party = 'retailer' and public.owns_order(order_id));

-- ---------------------------------------------------------------------------
-- Balance per order
-- ---------------------------------------------------------------------------

-- security_invoker makes the view respect the row security above.
-- Without it, a view runs as its creator and would show every order to everyone.
drop view if exists public.order_balances;
create view public.order_balances
with (security_invoker = true)
as
select
  o.id as order_id,
  o.order_number,
  o.customer_id,
  o.customer_name,
  o.status as order_status,
  o.created_at,
  t.order_total,
  p.confirmed_amount,
  p.pending_amount,
  p.disputed_amount,
  greatest(t.order_total - p.confirmed_amount, 0)::numeric(12,2) as amount_due,
  c.approved_amount as credit_amount,
  c.due_date as credit_due_date,
  (c.due_date is not null and c.due_date < current_date and t.order_total - p.confirmed_amount > 0) as is_overdue
from public.orders o
cross join lateral (
  select coalesce(sum(round(oi.effective_price * oi.quantity, 2)), 0)::numeric(12,2) as order_total
  from public.order_items oi
  where oi.order_id = o.id
) t
cross join lateral (
  select
    coalesce(sum(pay.acknowledged_amount) filter (where pay.status = 'verified'), 0)::numeric(12,2) as confirmed_amount,
    coalesce(sum(pay.claimed_amount) filter (where pay.status = 'awaiting_confirmation'), 0)::numeric(12,2) as pending_amount,
    coalesce(sum(pay.claimed_amount) filter (where pay.status = 'disputed'), 0)::numeric(12,2) as disputed_amount
  from public.payments pay
  where pay.order_id = o.id
) p
left join public.credit_obligations c on c.order_id = o.id;

revoke all on public.order_balances from anon;
grant select on public.order_balances to authenticated;

-- Same numbers as the view, for use inside the functions below.
create or replace function public.order_amounts(p_order_id uuid, out order_total numeric, out confirmed numeric, out pending numeric)
language sql
stable
security definer
set search_path = public
as $$
  select
    (select coalesce(sum(round(effective_price * quantity, 2)), 0) from public.order_items where order_id = p_order_id),
    (select coalesce(sum(acknowledged_amount), 0) from public.payments where order_id = p_order_id and status = 'verified'),
    (select coalesce(sum(claimed_amount), 0) from public.payments where order_id = p_order_id and status = 'awaiting_confirmation');
$$;

-- ---------------------------------------------------------------------------
-- Shared insert used by both sides
-- ---------------------------------------------------------------------------

create or replace function public._insert_payment(
  p_order_id uuid,
  p_party public.payment_party,
  p_method public.payment_method,
  p_amount numeric,
  p_idempotency_key uuid,
  p_reference text,
  p_paid_on date,
  p_cheque_number text,
  p_cheque_bank text,
  p_cheque_date date,
  p_notes text
)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments;
  v_reference text := nullif(trim(coalesce(p_reference, '')), '');
  v_duplicate boolean := false;
  v_amounts record;
  v_seller boolean := p_party = 'distributor';
begin
  if p_method not in ('upi', 'cash', 'bank_transfer', 'cheque') then
    raise exception using errcode = '22023', message = 'Choose cash, UPI, bank transfer or cheque.';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000 or round(p_amount, 2) <> p_amount then
    raise exception using errcode = '22023', message = 'Enter a valid amount in rupees (up to 2 decimal places).';
  end if;
  if p_idempotency_key is null then
    raise exception using errcode = '22023', message = 'Payment submission key is missing.';
  end if;
  if p_method in ('upi', 'bank_transfer') and v_reference is null then
    raise exception using errcode = '22023', message = 'Enter the UPI / bank transaction reference.';
  end if;
  if p_method = 'cheque' and (nullif(trim(coalesce(p_cheque_number, '')), '') is null
                              or nullif(trim(coalesce(p_cheque_bank, '')), '') is null
                              or p_cheque_date is null) then
    raise exception using errcode = '22023', message = 'Enter the cheque number, bank and cheque date.';
  end if;
  if length(coalesce(p_notes, '')) > 1000 or length(coalesce(v_reference, '')) > 160 then
    raise exception using errcode = '22023', message = 'Payment details are too long.';
  end if;
  if p_paid_on is not null and p_paid_on > current_date then
    raise exception using errcode = '22023', message = 'Payment date cannot be in the future.';
  end if;

  -- A retry with the same key returns the first result instead of a duplicate.
  select * into v_payment from public.payments where order_id = p_order_id and idempotency_key = p_idempotency_key;
  if found then return v_payment; end if;

  -- Lock the order so two payments at once can't both pass the amount check.
  perform 1 from public.orders where id = p_order_id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Order not found.';
  end if;
  select * into v_amounts from public.order_amounts(p_order_id);
  if p_amount > v_amounts.order_total - v_amounts.confirmed - v_amounts.pending then
    raise exception using errcode = '22023',
      message = format('This is more than the amount still due on this order (₹%s, after ₹%s already waiting for confirmation).',
                       greatest(v_amounts.order_total - v_amounts.confirmed - v_amounts.pending, 0), v_amounts.pending);
  end if;

  if v_reference is not null then
    v_duplicate := exists (select 1 from public.payments where method = p_method and transaction_reference = v_reference);
  end if;

  insert into public.payments(
    order_id, method, status, submitted_by, claimed_amount, acknowledged_amount,
    submitted_by_user, acknowledged_by, acknowledged_at, verified_at,
    transaction_reference, duplicate_reference_flag, transfer_date, cash_handed_at,
    cheque_number, cheque_bank, cheque_date, cheque_status, cheque_received_at,
    notes, idempotency_key
  ) values (
    p_order_id, p_method,
    -- Seller-recorded cash/UPI/bank is confirmed at once. Cheques wait until they clear.
    case when v_seller and p_method <> 'cheque' then 'verified' else 'awaiting_confirmation' end::public.payment_status,
    p_party, p_amount,
    case when v_seller and p_method <> 'cheque' then p_amount end,
    auth.uid(),
    case when v_seller and p_method <> 'cheque' then auth.uid() end,
    case when v_seller and p_method <> 'cheque' then now() end,
    case when v_seller and p_method <> 'cheque' then now() end,
    v_reference, v_duplicate,
    case when p_method in ('upi', 'bank_transfer') then coalesce(p_paid_on, current_date) end,
    case when p_method = 'cash' then coalesce(p_paid_on, current_date)::timestamptz end,
    case when p_method = 'cheque' then trim(p_cheque_number) end,
    case when p_method = 'cheque' then trim(p_cheque_bank) end,
    case when p_method = 'cheque' then p_cheque_date end,
    case when p_method = 'cheque' then (case when v_seller then 'received' else 'issued' end)::public.cheque_status end,
    case when p_method = 'cheque' and v_seller then now() end,
    nullif(trim(coalesce(p_notes, '')), ''),
    p_idempotency_key
  )
  returning * into v_payment;

  insert into public.payment_audit_logs(payment_id, order_id, event_type, actor_party, actor_user, details)
    values (v_payment.id, p_order_id, case when v_payment.status = 'verified' then 'payment_recorded_verified' else 'payment_submitted' end,
            p_party, auth.uid(),
            jsonb_build_object('method', p_method, 'amount', p_amount, 'duplicate_reference', v_duplicate));
  insert into public.payment_notifications(payment_id, order_id, recipient_party, event_type, payload)
    values (v_payment.id, p_order_id,
            case when v_seller then 'retailer' else 'distributor' end::public.payment_party,
            case when v_seller then 'payment_recorded_by_seller' else 'payment_submitted' end,
            jsonb_build_object('method', p_method, 'amount', p_amount));
  return v_payment;
end;
$$;

-- Internal helper: nobody calls it directly.
revoke all on function public._insert_payment(uuid, public.payment_party, public.payment_method, numeric, uuid, text, date, text, text, date, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Buyer actions
-- ---------------------------------------------------------------------------

create or replace function public.record_buyer_payment(
  p_order_id uuid,
  p_method public.payment_method,
  p_amount numeric,
  p_idempotency_key uuid,
  p_reference text default null,
  p_paid_on date default null,
  p_cheque_number text default null,
  p_cheque_bank text default null,
  p_cheque_date date default null,
  p_notes text default null
)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.owns_order(p_order_id) then
    raise exception using errcode = '42501', message = 'You can only record payments for your own orders.';
  end if;
  if exists (select 1 from public.orders where id = p_order_id and status = 'rejected') then
    raise exception using errcode = '22023', message = 'This order was rejected, so no payment is due.';
  end if;
  return public._insert_payment(p_order_id, 'retailer', p_method, p_amount, p_idempotency_key, p_reference,
                                p_paid_on, p_cheque_number, p_cheque_bank, p_cheque_date, p_notes);
end;
$$;

-- A buyer can withdraw their own claim while it is still waiting (for example, a typo).
create or replace function public.cancel_my_payment(p_payment_id uuid)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments;
begin
  select * into v_payment from public.payments where id = p_payment_id for update;
  if not found or not public.owns_order(v_payment.order_id) or v_payment.submitted_by <> 'retailer' then
    raise exception using errcode = '42501', message = 'Payment not found.';
  end if;
  if v_payment.status <> 'awaiting_confirmation' then
    raise exception using errcode = '22023', message = 'Only a payment that is still waiting for confirmation can be withdrawn.';
  end if;
  update public.payments
    set status = 'cancelled',
        cheque_status = case when method = 'cheque' then 'cancelled'::public.cheque_status else cheque_status end
    where id = p_payment_id returning * into v_payment;
  insert into public.payment_audit_logs(payment_id, order_id, event_type, actor_party, actor_user)
    values (v_payment.id, v_payment.order_id, 'payment_withdrawn', 'retailer', auth.uid());
  return v_payment;
end;
$$;

-- ---------------------------------------------------------------------------
-- Seller actions
-- ---------------------------------------------------------------------------

-- The seller records money they received (for example, cash collected on delivery).
create or replace function public.record_seller_payment(
  p_order_id uuid,
  p_method public.payment_method,
  p_amount numeric,
  p_idempotency_key uuid,
  p_reference text default null,
  p_paid_on date default null,
  p_cheque_number text default null,
  p_cheque_bank text default null,
  p_cheque_date date default null,
  p_notes text default null
)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_owner() then
    raise exception using errcode = '42501', message = 'Only the seller can record a received payment.';
  end if;
  return public._insert_payment(p_order_id, 'distributor', p_method, p_amount, p_idempotency_key, p_reference,
                                p_paid_on, p_cheque_number, p_cheque_bank, p_cheque_date, p_notes);
end;
$$;

-- The seller says "I did not receive this" or "I received a different amount".
create or replace function public.dispute_payment(p_payment_id uuid, p_reason text, p_amount_received numeric default null)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments;
begin
  if not public.is_owner() then
    raise exception using errcode = '42501', message = 'Only the seller can dispute a payment.';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 or length(p_reason) > 2000 then
    raise exception using errcode = '22023', message = 'Explain why this payment is disputed.';
  end if;
  if p_amount_received is not null and p_amount_received < 0 then
    raise exception using errcode = '22023', message = 'Amount received cannot be negative.';
  end if;
  select * into v_payment from public.payments where id = p_payment_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'Payment not found.'; end if;
  if v_payment.status <> 'awaiting_confirmation' then
    raise exception using errcode = '22023', message = 'Only a payment waiting for confirmation can be disputed.';
  end if;
  update public.payments
    set status = 'disputed', acknowledged_amount = p_amount_received, acknowledged_by = auth.uid(), acknowledged_at = now()
    where id = p_payment_id returning * into v_payment;
  insert into public.payment_disputes(payment_id, raised_by, reason, claimed_amount, acknowledged_amount)
    values (v_payment.id, 'distributor', trim(p_reason), v_payment.claimed_amount, p_amount_received);
  insert into public.payment_audit_logs(payment_id, order_id, event_type, actor_party, actor_user, details)
    values (v_payment.id, v_payment.order_id, 'payment_disputed', 'distributor', auth.uid(),
            jsonb_build_object('reason', trim(p_reason), 'amount_received', p_amount_received));
  insert into public.payment_notifications(payment_id, order_id, recipient_party, event_type, payload)
    values (v_payment.id, v_payment.order_id, 'retailer', 'payment_disputed', jsonb_build_object('reason', trim(p_reason)));
  return v_payment;
end;
$$;

-- Closes a dispute once both sides agree. A final amount of 0 means nothing was received.
create or replace function public.resolve_payment_dispute(p_payment_id uuid, p_final_amount numeric, p_resolution text)
returns public.payments
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment public.payments;
  v_amounts record;
begin
  if not public.is_owner() then
    raise exception using errcode = '42501', message = 'Only the seller can resolve a dispute.';
  end if;
  if length(trim(coalesce(p_resolution, ''))) < 3 or length(p_resolution) > 2000 then
    raise exception using errcode = '22023', message = 'Describe how the dispute was settled.';
  end if;
  if p_final_amount is null or p_final_amount < 0 then
    raise exception using errcode = '22023', message = 'Final amount must be 0 or more.';
  end if;
  select * into v_payment from public.payments where id = p_payment_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'Payment not found.'; end if;
  if v_payment.status <> 'disputed' then
    raise exception using errcode = '22023', message = 'This payment is not in dispute.';
  end if;
  perform 1 from public.orders where id = v_payment.order_id for update;
  select * into v_amounts from public.order_amounts(v_payment.order_id);
  if p_final_amount > v_amounts.order_total - v_amounts.confirmed then
    raise exception using errcode = '22023', message = 'Final amount is more than what is still due on this order.';
  end if;
  update public.payments
    set status = case when p_final_amount > 0 then 'verified' else 'rejected' end::public.payment_status,
        acknowledged_amount = p_final_amount,
        acknowledged_by = auth.uid(), acknowledged_at = now(),
        verified_at = case when p_final_amount > 0 then now() end,
        rejected_at = case when p_final_amount = 0 then now() end
    where id = p_payment_id returning * into v_payment;
  update public.payment_disputes
    set status = 'resolved', resolution = trim(p_resolution), resolved_by = auth.uid(), resolved_at = now()
    where payment_id = p_payment_id and status = 'open';
  insert into public.payment_audit_logs(payment_id, order_id, event_type, actor_party, actor_user, details)
    values (v_payment.id, v_payment.order_id, 'dispute_resolved', 'distributor', auth.uid(),
            jsonb_build_object('final_amount', p_final_amount, 'resolution', trim(p_resolution)));
  insert into public.payment_notifications(payment_id, order_id, recipient_party, event_type, payload)
    values (v_payment.id, v_payment.order_id, 'retailer', 'dispute_resolved',
            jsonb_build_object('final_amount', p_final_amount, 'resolution', trim(p_resolution)));
  return v_payment;
end;
$$;

-- Gives an order credit: the buyer can pay later, by p_due_date.
-- The credit amount is whatever is still due on the order right now.
create or replace function public.set_order_credit(p_order_id uuid, p_due_date date, p_notes text default null)
returns public.credit_obligations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_credit public.credit_obligations;
  v_amounts record;
begin
  if not public.is_owner() then
    raise exception using errcode = '42501', message = 'Only the seller can give credit.';
  end if;
  if p_due_date is null or p_due_date < current_date then
    raise exception using errcode = '22023', message = 'Choose a due date that is today or later.';
  end if;
  select * into v_amounts from public.order_amounts(p_order_id);
  if v_amounts.order_total - v_amounts.confirmed <= 0 then
    raise exception using errcode = '22023', message = 'Nothing is due on this order.';
  end if;
  insert into public.credit_obligations(order_id, approved_amount, due_date, approved_by, notes)
  values (p_order_id, v_amounts.order_total - v_amounts.confirmed, p_due_date, auth.uid(), nullif(trim(coalesce(p_notes, '')), ''))
  on conflict (order_id) do update
    set approved_amount = excluded.approved_amount, due_date = excluded.due_date,
        approved_by = excluded.approved_by, approved_at = now(), notes = excluded.notes
  returning * into v_credit;
  update public.orders set credit_due_date = p_due_date where id = p_order_id;
  insert into public.payment_audit_logs(order_id, event_type, actor_party, actor_user, details)
    values (p_order_id, 'credit_given', 'distributor', auth.uid(),
            jsonb_build_object('amount', v_credit.approved_amount, 'due_date', p_due_date));
  insert into public.payment_notifications(order_id, recipient_party, event_type, payload)
    values (p_order_id, 'retailer', 'credit_given', jsonb_build_object('amount', v_credit.approved_amount, 'due_date', p_due_date));
  return v_credit;
end;
$$;

-- ---------------------------------------------------------------------------
-- Who can call what
-- ---------------------------------------------------------------------------

revoke all on function public.ensure_customer() from public, anon;
grant execute on function public.ensure_customer() to authenticated;
revoke all on function public.save_my_customer_profile(text, text) from public, anon;
grant execute on function public.save_my_customer_profile(text, text) to authenticated;
revoke all on function public.link_order_to_customer() from public, anon, authenticated;
revoke all on function public.owns_order(uuid) from public, anon;
grant execute on function public.owns_order(uuid) to authenticated;
revoke all on function public.order_amounts(uuid) from public, anon, authenticated;
revoke all on function public.record_buyer_payment(uuid, public.payment_method, numeric, uuid, text, date, text, text, date, text) from public, anon;
grant execute on function public.record_buyer_payment(uuid, public.payment_method, numeric, uuid, text, date, text, text, date, text) to authenticated;
revoke all on function public.cancel_my_payment(uuid) from public, anon;
grant execute on function public.cancel_my_payment(uuid) to authenticated;
revoke all on function public.record_seller_payment(uuid, public.payment_method, numeric, uuid, text, date, text, text, date, text) from public, anon;
grant execute on function public.record_seller_payment(uuid, public.payment_method, numeric, uuid, text, date, text, text, date, text) to authenticated;
revoke all on function public.dispute_payment(uuid, text, numeric) from public, anon;
grant execute on function public.dispute_payment(uuid, text, numeric) to authenticated;
revoke all on function public.resolve_payment_dispute(uuid, numeric, text) from public, anon;
grant execute on function public.resolve_payment_dispute(uuid, numeric, text) to authenticated;
revoke all on function public.set_order_credit(uuid, date, text) from public, anon;
grant execute on function public.set_order_credit(uuid, date, text) to authenticated;
