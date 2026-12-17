-- Buyer/seller payment flow test. Run with: bash supabase/tests/local/run.sh
\set ON_ERROR_STOP 1
\pset pager off
set client_min_messages = warning;
-- Helpers (run as whoever calls them)
create schema if not exists t;
grant usage on schema t to anon, authenticated;
create or replace function t.expect_error(p_sql text, p_pattern text) returns text language plpgsql as $$
begin
  execute p_sql;
  raise exception 'EXPECTED ERROR matching "%" but statement succeeded: %', p_pattern, p_sql;
exception when others then
  if sqlerrm like 'EXPECTED ERROR%' then raise; end if;
  if sqlerrm not ilike '%' || p_pattern || '%' then
    raise exception 'Wrong error for %: got "%", expected "%"', p_sql, sqlerrm, p_pattern;
  end if;
  return 'ok (blocked): ' || sqlerrm;
end $$;
create or replace function t.eq(p_label text, p_got anyelement, p_want anyelement) returns text language plpgsql as $$
begin
  if p_got is distinct from p_want then raise exception 'FAIL %: got %, want %', p_label, p_got, p_want; end if;
  return 'ok: ' || p_label || ' = ' || coalesce(p_got::text, 'null');
end $$;
grant execute on all functions in schema t to anon, authenticated;
create or replace function t.as_user(p_uid uuid) returns void language sql as $$ select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false) $$;
grant execute on all functions in schema t to anon, authenticated;

-- Fixtures
insert into auth.users(id, email) values ('00000000-0000-0000-0000-00000000000a', 'owner@example.test');
insert into public.admin_users(user_id) values ('00000000-0000-0000-0000-00000000000a');
insert into auth.users(id, phone, phone_confirmed_at) values
  ('00000000-0000-0000-0000-00000000000b', '919800000001', now()),
  ('00000000-0000-0000-0000-00000000000c', '919800000002', now()),
  ('00000000-0000-0000-0000-00000000000d', '919800000003', null); -- phone not verified
insert into public.products(id, sku, name, mrp, base_price) values ('11111111-1111-1111-1111-111111111111', 'SKU1', 'Test soap', 120, 100);

\echo '--- Buyer B places an order while signed in'
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000000b');
select order_number from public.submit_order_request('Buyer B', '+91 98000 00001', '', '', '', 'idem-key-buyer-b-0001',
  '[{"product_id":"11111111-1111-1111-1111-111111111111","quantity":10}]');
select t.eq('B sees own order in balances', (select count(*) from public.order_balances), 1::bigint);
select t.eq('order total', (select order_total from public.order_balances), 1000.00::numeric);
select t.eq('amount due', (select amount_due from public.order_balances), 1000.00::numeric);
select t.eq('B profile auto-created', (select phone from public.customers), '919800000001');
select name from public.save_my_customer_profile('Buyer B', 'B Stores');
reset role;
select id as order_b from public.orders where customer_name = 'Buyer B' \gset

\echo '--- Other people cannot see it'
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000000c');
select t.eq('C sees no balances', (select count(*) from public.order_balances), 0::bigint);
select t.eq('C sees no orders', (select count(*) from public.orders), 0::bigint);
select t.expect_error(format($$select public.record_buyer_payment(%L, 'cash', 10, gen_random_uuid())$$, :'order_b'), 'your own orders');
select t.as_user('00000000-0000-0000-0000-00000000000d');
select t.eq('unverified phone gets no customer row', (select public.ensure_customer()), null::uuid);
reset role;
set role anon;
select t.as_user(null);
select t.expect_error('select count(*) from public.order_balances', 'permission denied');
select t.expect_error(format($$select public.record_buyer_payment(%L, 'cash', 10, gen_random_uuid())$$, :'order_b'), 'permission denied');
select t.expect_error($$select * from public.order_payment_summary$$, 'does not exist');
reset role;

\echo '--- Buyer B records payments'
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000000b');
select status, claimed_amount from public.record_buyer_payment(:'order_b', 'cash', 400, '22222222-0000-0000-0000-000000000001', p_notes => 'Gave to delivery boy');
-- same key again = same payment, no duplicate
select t.eq('retry is not duplicated', (select count(*) from public.payments), 1::bigint);
select (public.record_buyer_payment(:'order_b', 'cash', 400, '22222222-0000-0000-0000-000000000001')).id is not null as retried;
select t.eq('retry is not duplicated', (select count(*) from public.payments), 1::bigint);
select t.eq('pending counted', (select pending_amount from public.order_balances), 400.00::numeric);
select t.eq('due unchanged until seller confirms', (select amount_due from public.order_balances), 1000.00::numeric);
select t.expect_error(format($$select public.record_buyer_payment(%L, 'cash', 700, gen_random_uuid())$$, :'order_b'), 'more than the amount still due');
select t.expect_error(format($$select public.record_buyer_payment(%L, 'upi', 50, gen_random_uuid())$$, :'order_b'), 'transaction reference');
select t.expect_error(format($$select public.record_buyer_payment(%L, 'cheque', 50, gen_random_uuid())$$, :'order_b'), 'cheque number');
select t.expect_error(format($$select public.record_buyer_payment(%L, 'credit', 50, gen_random_uuid())$$, :'order_b'), 'Choose cash');
select t.expect_error(format($$select public.record_buyer_payment(%L, 'cash', 10.555, gen_random_uuid())$$, :'order_b'), 'valid amount');
select t.expect_error(format($$select public.record_seller_payment(%L, 'cash', 10, gen_random_uuid())$$, :'order_b'), 'Only the seller');
select t.expect_error(format($$insert into public.payments(order_id, method, submitted_by, claimed_amount, idempotency_key, status) values (%L, 'cash', 'retailer', 1, gen_random_uuid(), 'verified')$$, :'order_b'), 'row-level security');
with u as (update public.orders set status = 'fulfilled' returning 1) select count(*) as upd from u \gset
select t.eq('B cannot edit orders directly', :upd::bigint, 0::bigint);
select status, cheque_status from public.record_buyer_payment(:'order_b', 'cheque', 300, '22222222-0000-0000-0000-000000000002',
  p_cheque_number => '000123', p_cheque_bank => 'SBI', p_cheque_date => current_date);
select status from public.record_buyer_payment(:'order_b', 'upi', 200, '22222222-0000-0000-0000-000000000003', p_reference => 'UPI-REF-1');
select t.expect_error(format($$select public.verify_payment(%L, 400)$$, '00000000-0000-0000-0000-000000000000'), 'Only an authorized distributor');
reset role;
select id as pay_cash from public.payments where idempotency_key = '22222222-0000-0000-0000-000000000001' \gset
select id as pay_cheque from public.payments where idempotency_key = '22222222-0000-0000-0000-000000000002' \gset
select id as pay_upi from public.payments where idempotency_key = '22222222-0000-0000-0000-000000000003' \gset

\echo '--- Seller confirms, disputes and records'
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000000a');
select t.eq('owner sees all balances', (select count(*) from public.order_balances), 1::bigint);
select status from public.verify_payment(:'pay_cash', 400);
select t.eq('due after cash confirmed', (select amount_due from public.order_balances), 600.00::numeric);
select t.expect_error(format($$select public.verify_payment(%L, 300)$$, :'pay_cheque'), 'only after it has cleared');
select cheque_status from public.update_cheque_status(:'pay_cheque', 'deposited');
select cheque_status from public.update_cheque_status(:'pay_cheque', 'cleared');
select status from public.verify_payment(:'pay_cheque', 300);
select t.eq('due after cheque cleared', (select amount_due from public.order_balances), 300.00::numeric);
select status from public.dispute_payment(:'pay_upi', 'No UPI credit received in bank statement', 0);
select t.eq('dispute row', (select count(*) from public.payment_disputes where status = 'open'), 1::bigint);
select status from public.resolve_payment_dispute(:'pay_upi', 0, 'Buyer confirmed UPI failed');
select t.eq('dispute resolved', (select status::text from public.payment_disputes), 'resolved');
select t.eq('due after rejected dispute', (select amount_due from public.order_balances), 300.00::numeric);
select status, acknowledged_amount from public.record_seller_payment(:'order_b', 'cash', 100, gen_random_uuid(), p_notes => 'Collected on delivery');
select t.eq('due after seller cash', (select amount_due from public.order_balances), 200.00::numeric);
select approved_amount, due_date from public.set_order_credit(:'order_b', current_date + 15, '15 days credit');
select t.eq('credit shown', (select credit_amount from public.order_balances), 200.00::numeric);
select t.eq('not overdue', (select is_overdue from public.order_balances), false);
reset role;

\echo '--- Old bug: amount mismatch in verify_payment used to crash'
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000000b');
select status from public.record_buyer_payment(:'order_b', 'cash', 150, '22222222-0000-0000-0000-000000000004');
select status from public.record_buyer_payment(:'order_b', 'cash', 50, '22222222-0000-0000-0000-000000000005');
select status from public.cancel_my_payment((select id from public.payments where idempotency_key = '22222222-0000-0000-0000-000000000005'));
select t.as_user('00000000-0000-0000-0000-00000000000a');
select status from public.verify_payment((select id from public.payments where idempotency_key = '22222222-0000-0000-0000-000000000004'), 120);
select t.eq('mismatch creates dispute', (select count(*) from public.payment_disputes where status = 'open'), 1::bigint);
select status, acknowledged_amount from public.resolve_payment_dispute((select id from public.payments where idempotency_key = '22222222-0000-0000-0000-000000000004'), 120, 'Counted 120 in cash');
select t.eq('final due', (select amount_due from public.order_balances), 80.00::numeric);
reset role;

\echo '--- Buyer sees history; anonymous order + token path still works'
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000000b');
select t.eq('B sees own payments', (select count(*) from public.payments), 6::bigint);
select t.eq('B sees dispute reasons', (select count(*) from public.payment_disputes), 2::bigint);
select t.eq('B sees credit', (select count(*) from public.credit_obligations), 1::bigint);
select t.eq('B sees notifications', (select count(*) > 0 from public.payment_notifications), true);
reset role;
set role anon;
select t.as_user(null);
select order_id as anon_order from public.submit_order_request('Walk In', '9800000009', '', '', '', 'idem-key-anonymous-00001',
  '[{"product_id":"11111111-1111-1111-1111-111111111111","quantity":1}]') \gset
select public.issue_order_access_token(:'anon_order', 'idem-key-anonymous-00001') as tok \gset
select status from public.submit_retailer_payment_claim(:'tok', 'cash', 50, gen_random_uuid());
reset role;
select t.eq('anon order not linked to anyone', (select customer_id from public.orders where id = :'anon_order'), null::uuid);
\echo 'ALL TESTS PASSED'
