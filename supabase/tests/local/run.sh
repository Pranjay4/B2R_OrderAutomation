#!/usr/bin/env bash
# Runs every migration, then re-runs 007-009 (they must be safe to repeat), then the
# buyer/seller payment flow test, on a throwaway Postgres in Docker. Never touches Supabase.
# Usage: bash supabase/tests/local/run.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
NAME=tradescheme-sqltest
docker rm -f "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=test \
  -v "$PWD/migrations":/migrations:ro -v "$PWD/tests/local":/tests:ro postgres:15-alpine >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1' EXIT
until docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done; sleep 2
run() { docker exec "$NAME" psql -U postgres -v ON_ERROR_STOP=1 -q -t -f "$1" >/dev/null 2>/tmp/tradescheme-sqltest.err || { echo "FAILED: $1"; grep -v NOTICE /tmp/tradescheme-sqltest.err; exit 1; }; }
run /tests/000_supabase_stub.sql
for f in migrations/*.sql; do run "/migrations/$(basename "$f")"; done
for f in 007_payment_tracking.sql 008_fix_order_access_token.sql 009_customer_ledger.sql 010_business_timezone.sql; do run "/migrations/$f"; done
echo "Migrations OK (007-010 re-run OK)"
docker exec "$NAME" psql -U postgres -v ON_ERROR_STOP=1 -q -t -f /tests/009_customer_ledger_flow.sql 2>&1 | grep -E "ok|FAIL|ERROR|PASSED|---"
