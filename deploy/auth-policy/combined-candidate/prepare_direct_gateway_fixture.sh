#!/usr/bin/env bash
# Test-only disposable, isolated PostgreSQL/Auth fixture. No live stack changes.
set -euo pipefail
set +x
umask 077
[[ "$(hostname -s)" == spark-pentest ]] || exit 65
[[ $# == 2 ]] || { echo "Usage: $0 REVIEWED_BUNDLE_DIR CANDIDATE_IMAGE_ID"; exit 64; }
bundle="$(realpath -e -- "$1")"
[[ "$bundle" == /root/spark-gateway-fixture-20261227/bundle ]] || exit 65
auth="$2"
[[ "$auth" =~ ^sha256:[0-9a-f]{64}$ && "$auth" == "$(docker image inspect -f '{{.Id}}' spark-gotrue:2.200.0-combined-9cd26e6469cd)" ]] || exit 65
here="$(cd "$(dirname "$0")" && pwd)"
docker image inspect "$auth" postgres:17 >/dev/null
test ! -e "$bundle/../fixture-runtime.env"
suffix="$(openssl rand -hex 8)"
net="spark-edge-fixture-$suffix"
net_id=""; pg_id=""; api_id=""; success=false
cleanup(){
  local rc=$?
  trap - EXIT
  if [[ "$success" != true ]]; then
    for id in "$api_id" "$pg_id"; do [[ -z "$id" ]] || docker rm -f -v "$id" >/dev/null 2>&1 || true; done
    [[ -z "$net_id" ]] || docker network rm "$net_id" >/dev/null 2>&1 || true
  fi
  exit "$rc"
}
trap cleanup EXIT
net_id="$(docker network create --internal --label spark.asvs.edge-fixture=1 "$net")"
pw="$(openssl rand -hex 24)"
jwt="$(openssl rand -hex 32)"
key="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
pg_id="$(docker create --pull=never --name "$net-db" --label spark.asvs.edge-fixture=1 --network "$net_id" --network-alias db --memory 1g -e "POSTGRES_PASSWORD=$pw" postgres:17)"
docker start "$pg_id" >/dev/null
for i in $(seq 1 60); do docker exec "$pg_id" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 2; done
docker exec "$pg_id" pg_isready -h 127.0.0.1 -U postgres >/dev/null
docker exec -i "$pg_id" psql -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;
ALTER ROLE postgres SET search_path TO auth, public;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
SQL
api_id="$(docker create --pull=never --name "$net-auth" --label spark.asvs.edge-fixture=1 --network "$net_id" --network-alias auth --network-alias api --memory 1g \
-e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://auth:9999 \
-e GOTRUE_SITE_URL=https://spark-app.localhost:18443 -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_NAMESPACE=auth \
-e "GOTRUE_DB_DATABASE_URL=postgres://postgres:$pw@db:5432/postgres?sslmode=disable" \
-e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e "GOTRUE_JWT_SECRET=$jwt" -e GOTRUE_JWT_EXP=3600 \
-e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true -e GOTRUE_PASSWORD_MIN_LENGTH=8 \
-e GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true -e GOTRUE_MFA_TOTP_ENROLL_ENABLED=true -e GOTRUE_MFA_TOTP_VERIFY_ENABLED=true \
-e SPARK_NATIVE_PASSWORD_CODE_ENABLED=true -e SPARK_NATIVE_PASSWORD_CODE_CLIENT=spark-test-browser \
-e SPARK_NATIVE_PASSWORD_CODE_REDIRECT=https://spark-app.localhost:18443/auth/callback -e "SPARK_NATIVE_PASSWORD_CODE_KEY=$key" "$auth")"
docker start "$api_id" >/dev/null
ready=false
for i in $(seq 1 60); do
  if docker exec "$pg_id" psql -U postgres -Atc "select to_regclass('auth.spark_password_codes') is not null" | grep -qx t; then ready=true; break; fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$api_id" 2>/dev/null)" == true ]] || break
  sleep 2
done
[[ "$ready" == true ]] || { echo "FAIL: native Auth schema not ready"; exit 1; }
# The stock helper definitions from existing Test Postgres are code only.
# No production source, user data or configuration is queried. Stock helpers
# evaluate JWT claims; no always-true fixture replacement is introduced.
docker exec -e PGOPTIONS="-c default_transaction_read_only=on" supabase-db psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1 -c \
"select pg_get_functiondef(p.oid)||';' from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='auth' and p.proname in ('uid','jwt','role') and p.pronargs=0 order by p.proname" >"$bundle/../native-helpers.sql"
[[ "$(grep -c '^CREATE OR REPLACE FUNCTION auth\.' "$bundle/../native-helpers.sql")" == 3 ]] || { echo "FAIL: stock Test auth helper count"; exit 1; }
docker exec -i "$pg_id" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null <"$bundle/../native-helpers.sql"
# Apply only to new, isolated database. Captured local error log never includes
# application rows; only schema/DDL. Do not copy it outside Test.
if ! bash "$here/restore_test_subset.sh" "$bundle" "$pg_id" >"$bundle/../restore-fixture.log" 2>&1; then
  echo "FAIL: fixture schema restore; inspect local sanitized error"
  grep -E '^psql:.*ERROR:' "$bundle/../restore-fixture.log" | tail -n 2 | cut -c1-200
  exit 1
fi
echo "Gateway fixture schema restored; verified empty application tables"
# Only synthetic fixture credentials; never echo or log.
printf 'NET_ID=%s\nPG_ID=%s\nAUTH_ID=%s\nFIXTURE_PW=%s\nJWT_SECRET=%s\nCODE_KEY=%s\n' "$net_id" "$pg_id" "$api_id" "$pw" "$jwt" "$key" >"$bundle/../fixture-runtime.env"
chmod 600 "$bundle/../fixture-runtime.env"
success=true
echo "Isolated fixture prepared; no published ports or real user records."
