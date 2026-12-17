-- 010: Use the business's local date (India) instead of the database's UTC date.
-- Run after 009. Safe to run more than once.
--
-- Why: Supabase runs in UTC, 5½ hours behind India. Between midnight and 5:30 am IST the
-- database still thinks it is yesterday, so:
--   * a buyer recording a payment made "today" was rejected as a future date;
--   * credit "overdue" flags flipped 5½ hours late.
-- Every date comparison in the payment ledger now goes through public.business_today().

create or replace function public.business_today()
returns date
language sql
stable
set search_path = public
as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

grant execute on function public.business_today() to anon, authenticated;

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
  (c.due_date is not null and c.due_date < public.business_today() and t.order_total - p.confirmed_amount > 0) as is_overdue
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
  if p_paid_on is not null and p_paid_on > public.business_today() then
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
    case when p_method in ('upi', 'bank_transfer') then coalesce(p_paid_on, public.business_today()) end,
    case when p_method = 'cash' then coalesce(p_paid_on, public.business_today())::timestamptz end,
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

revoke all on function public._insert_payment(uuid, public.payment_party, public.payment_method, numeric, uuid, text, date, text, text, date, text) from public, anon, authenticated;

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
  if p_due_date is null or p_due_date < public.business_today() then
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

revoke all on function public.set_order_credit(uuid, date, text) from public, anon;
grant execute on function public.set_order_credit(uuid, date, text) to authenticated;
