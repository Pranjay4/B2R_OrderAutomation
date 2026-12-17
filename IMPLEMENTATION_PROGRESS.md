# Phase 1 Implementation Progress

**Phase:** Security and data integrity  
**Status:** Implemented in code; Supabase migration pending manual application and owner provisioning.  
**Date:** 12 November 2026

## Completed tasks

- Added an owner allow-list table and `is_owner()` database authorization helper.
- Replaced unrestricted authenticated-user CRUD policies with owner-only policies.
- Removed direct anonymous insert policies for `orders` and `order_items`.
- Added current-validity checks to public scheme-slab reads.
- Added order idempotency storage and indexes for order/status and foreign-key access paths.
- Added a transactional `submit_order_request` PostgreSQL RPC.
- Moved order submission from browser-direct table inserts to `/api/orders`.
- Added server-side request validation using the existing `zod` dependency.
- Made the RPC derive product names, SKUs, prices, schemes, discounts, and free quantities from database records.
- Added duplicate-submit protection using an idempotency key.
- Marked fallback catalogue data as preview mode.
- Disabled ordering when preview data is shown or the live catalogue fails to load.
- Updated the visible cart estimate to use scheme-adjusted payable values.

## Files modified

- `src/app/page.tsx`
- `src/components/catalogue.tsx`
- `src/lib/data.ts`
- `src/lib/types.ts`
- `src/app/api/orders/route.ts`
- `supabase/migrations/003_phase1_security.sql`
- `IMPLEMENTATION_PROGRESS.md`

## Database migration

New migration:

```text
supabase/migrations/003_phase1_security.sql
```

It adds:

- `public.admin_users`
- `public.is_owner()`
- `orders.idempotency_key`
- Idempotency, status, and foreign-key indexes
- Owner-only administrative RLS policies
- Current-validity public slab policy
- `public.submit_order_request(...)`

The RPC is `SECURITY DEFINER`, has a fixed `search_path`, and is executable by anonymous and authenticated callers. It is the only intended public order-write path.

## Manual Supabase actions required

The migration has **not** been applied to the live Supabase project by this implementation.

Before applying it:

1. Confirm a current database backup exists.
2. Identify the designated owner’s Supabase Auth UUID.
3. Apply migrations `003_phase1_security.sql` after `001_initial.sql` and `002_order_references.sql`.
4. Provision the owner explicitly:

   ```sql
   insert into public.admin_users (user_id, role)
   values ('DESIGNATED_OWNER_AUTH_UUID', 'owner');
   ```

5. Verify the owner can sign in and load `/admin`.
6. Verify an authenticated user not present in `admin_users` cannot access administrative data.
7. Verify anonymous users can submit only through the RPC and cannot directly insert into either order table.

Do not commit the owner UUID or any service-role credential.

## Tests and actual results

### Passed

- `npx tsc --noEmit`
- `npm run build`
- `git diff --check`

The production build compiled `/api/orders` and completed Next.js type checking and static generation successfully.

### Not run / blocked

- `npm run lint` was not completed because the repository has no ESLint configuration and Next.js opened its interactive setup prompt. No lint configuration was added as part of Phase 1.
- Database/RLS tests were not run against Supabase because applying the migration or executing production-data mutations was not authorized.
- RPC integration tests were not run because no local Supabase test instance or SQL test runner is configured.
- Browser order submission against the live database was intentionally not performed before migration application.

## Known limitations

- Rate limiting and bot protection are not yet implemented. The RPC has payload, quantity, and line-count limits plus idempotency, but production abuse protection still needs an Edge Function, hosting-provider control, or CAPTCHA/Turnstile.
- The database RPC supports the existing buy-X-get-Y, percentage, and slab scheme models, but the admin UI still lacks slab-tier CRUD. That belongs to Phase 2.
- Customer notifications, secure order-status lookup, audit-event writes, and order lifecycle history remain Phase 2 work.
- The browser creates the idempotency key when the order modal mounts. A retry in the same modal is protected; a new modal creates a new request key by design.
- Owner provisioning is intentionally manual so the migration cannot guess which existing Auth user is trusted.

## Remaining risks

1. Until the migration is applied and the owner is provisioned, the old permissive RLS policies remain active in the live database.
2. Until rate limiting is deployed, anonymous callers can still intentionally invoke the valid RPC at high volume.
3. Existing historical orders have a null idempotency key and are not retroactively deduplicated.
4. Direct owner-level writes remain possible for the designated owner, as intended for the current single-owner model; future staff roles should use narrower permissions.

## Phase 1 completion gate

Code implementation and local build validation are complete, but Phase 1 is not fully production-complete until the migration is applied and the owner/anonymous/unlisted-user RLS scenarios are verified in a test or controlled Supabase environment.

## Phase 2A: Slab-tier management

**Status:** Implemented in code; migration and owner-authenticated browser verification pending manual application.

- Added reusable slab validation for positive quantities, valid ranges, non-overlapping tiers, and 0–100% discounts.
- Added add/remove/edit controls for slab tiers in the owner scheme form.
- Existing slab tiers are loaded when editing a scheme.
- Added `004_phase2_scheme_management.sql` with an owner-only transactional RPC that saves the parent scheme and replaces its slabs atomically.
- Non-slab schemes cannot retain stale slab rows.
- Slab schemes require at least one tier and support an open-ended final range.

### Phase 2A validation

- `npx tsc --noEmit` passed.
- `npm run build` passed.
- `git diff --check` passed.
- Live RPC and RLS verification remains pending until migration `004_phase2_scheme_management.sql` is applied in Supabase.

### Manual Phase 2A completion gate

1. Apply `004_phase2_scheme_management.sql` after the Phase 1 migration.
2. As the designated owner, create a slab scheme with adjacent ranges and an open-ended final range.
3. Confirm invalid overlapping ranges are rejected without saving partial data.
4. Edit the scheme, remove a tier, and confirm the public calculator reflects the saved ranges.
5. Change a slab scheme to another type and confirm old slab rows are removed.

Do not begin Phase 2B until these owner-authenticated checks pass.

## Phase 3: Payment tracking foundation

**Status:** Implemented in code; migration `007_payment_tracking.sql` requires controlled Supabase application and verification.

- Added normalized payment records for UPI, cash, bank transfer, credit, payment-on-delivery and cheque workflows.
- Added two-party acknowledgement states, immutable audit events, disputes, credit obligations, notifications and duplicate-reference flags.
- Added a private `payment-evidence` bucket with server-side MIME and size validation.
- Added one-time order access tokens so anonymous order submitters can later identify their order without exposing financial data by order number or phone alone.
- Added retailer claim and owner acknowledgement APIs plus cheque status transitions that reverse bounced cheques without deleting the original record.
- Added Payments & Collections to the owner workspace with verified, pending and disputed totals.

### Phase 3 manual verification gate

1. Apply `007_payment_tracking.sql` only after migrations `001` through `006`.
2. Verify the private bucket has no public read policy.
3. Submit an order and retain the returned access token; confirm a token can create only a payment claim for its order.
4. Confirm a mismatched acknowledgement creates a dispute and never contributes to verified collections.
5. Confirm a cheque cannot be verified before `cleared`, and a bounced cheque becomes `reversed` while preserving its audit history.
6. Exercise owner and unauthenticated access checks in a non-production Supabase project before production rollout.

## Phase 3B: Buyer accounts and per-order payment ledger

**Status:** Implemented, tested end to end on a local Supabase stack, and applied to the live project (OrderSKU) on 18 Dec 2026 (migrations 007, 008, 009, 010). One step left for you: connect an SMS provider (see "How to apply" step 3). Until then buyers cannot sign in on the live site; everything else works.

### What it does

- Buyers sign in at `/account` with their phone number (Supabase SMS OTP). Orders they place while signed in are linked to them automatically.
- For each order the buyer sees the total, what the seller has confirmed, what is waiting, what they still owe, and any credit due date.
- The buyer records "I paid ₹X" by cash, UPI, bank transfer or cheque. It stays **waiting** until the seller confirms it. Buyers can withdraw a waiting claim entered by mistake.
- The seller (Payments & Collections tab) confirms payments, disputes them ("not received" / "different amount"), settles disputes, moves cheques through received → deposited → cleared / bounced, records payments they received directly, and gives an order credit with a due date. Overdue credit is highlighted.
- Only confirmed payments reduce what is owed. A payment can't exceed what is still due on the order.

### SQL changes

- `007_payment_tracking.sql` rewritten so it can be run again safely, with these fixes:
  - `verify_payment` inserted a non-existent `order_id` column into `payment_disputes` (crashed on any amount mismatch).
  - `submit_retailer_payment_claim` could not find `digest()` on Supabase (`extensions` schema missing from `search_path`).
  - `order_payment_summary` view ignored row security and exposed every order's totals; it is dropped.
  - Owner-only functions were still executable by `anon` (Supabase grants functions to `anon` by default).
- `009_customer_ledger.sql` (new): `customers` table, `orders.customer_id` + auto-link trigger, buyer read policies, `order_balances` view (`security_invoker`), and the functions `record_buyer_payment`, `cancel_my_payment`, `record_seller_payment`, `dispute_payment`, `resolve_payment_dispute`, `set_order_credit`, `save_my_customer_profile`, `ensure_customer`.
- Each payment action is one database function, so the payment, audit log entry and notification are saved together or not at all.

### How to apply in Supabase

1. ~~Run 007, 008, 009, 010 in the SQL editor.~~ **Done on 18 Dec 2026.** All four are safe to run again. Any new database (a fresh project) needs 001–010 in order.
2. **Still to do (needs your Twilio account):** Authentication → Sign In / Providers → Phone. Turn it on, pick Twilio, paste your Account SID, Auth Token and Message Service SID, save. To test without paying for SMS, add a test number in the same screen, for example `919999900001=123456`, then sign in at `/account` with 99999 00001 and code 123456.
3. Sign in at `/account`, place an order from the catalogue, record a payment, then confirm it in `/admin` → Payments & Collections.

### Tests

- **Local Supabase stack** (real Auth + API, nothing touches the live project). Needs Docker.
  ```bash
  SUPABASE_AUTH_SMS_TWILIO_AUTH_TOKEN=local-placeholder npx supabase start -x realtime,imgproxy,edge-runtime,logflare,vector,supavisor,studio,postgres-meta
  node scripts/local/seed.mjs     # test owner, 4 products, 3 schemes
  node scripts/local/e2e.mjs      # 54 checks: buyer, seller, privacy, cheques, disputes, credit, timezone
  ```
  Then start "next-dev-local-supabase" from `.claude/launch.json` (port 3100) to click through the app against it. Test logins (local only): owner `owner@tradescheme.test` / `local-owner-test-only`; buyers 99999 00001 and 99999 00002, code `123456`. Stop with `npx supabase stop`.
- `bash supabase/tests/local/run.sh`: plain-Postgres SQL test, re-runs 007–010. **All passed.**
- **Clicked through in the browser** (local stack): buyer phone sign-in, order linked to account, form pre-filled, "I paid ₹300 by UPI", withdraw; owner confirms, disputes, settles, gives credit, records cash; order status change; add product; create + publish a scheme. Live site (read-only): catalogue, product page, sign-in screens.
- `npx tsc --noEmit`, `npm run build`: passed.

### Bugs found and fixed during testing (18 Dec 2026)

- A buyer signed in with their phone could open the owner workspace at `/admin` (data stayed protected by the database, but the screen showed). Now shows "This account is not the owner".
- **Timezone:** the payment form and the database used UTC. Between midnight and 5:30 am in India, "today" was yesterday and a payment dated today was rejected. Editing a scheme also moved its start/end 5½ hours earlier on each save. Fixed in `src/lib/dates.ts` and migration `010_business_timezone.sql`.
- Every product page (`/products/...`) crashed with a server error (HTTP 500).
- A broken product image link showed a broken-image icon; it now shows the brand letter.
- With several live schemes on one product the catalogue could show a different offer than the one used to price the order.
- Order form now fills in a signed-in buyer's details; seller payment tables had cramped columns.
