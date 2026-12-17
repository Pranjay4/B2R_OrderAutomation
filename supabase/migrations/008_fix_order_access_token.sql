-- Supabase projects may not expose gen_random_bytes(). Use UUID entropy instead.
create extension if not exists "pgcrypto" with schema extensions;

create or replace function public.issue_order_access_token(p_order_id uuid, p_idempotency_key text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if not exists (
    select 1
    from public.orders
    where id = p_order_id
      and idempotency_key = p_idempotency_key
  ) then
    raise exception using errcode = '42501', message = 'Order access could not be established.';
  end if;

  insert into public.order_access_tokens(order_id, token_hash)
  values (p_order_id, encode(digest(v_token, 'sha256'), 'hex'));

  return v_token;
end;
$$;

revoke all on function public.issue_order_access_token(uuid, text) from public;
grant execute on function public.issue_order_access_token(uuid, text) to anon, authenticated;
