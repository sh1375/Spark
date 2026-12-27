#!/usr/bin/env bash
# Test only. Creates disposable internal Docker network and containers; no host ports,
# production volumes, identities, or secrets. Requires local images and openssl.
set -euo pipefail
# Never trace fixture secrets or dump container configuration/logs.
set +x
[[ $# -ge 1 && $# -le 3 ]] || { echo "Usage: $0 AUTH_CANDIDATE_IMAGE [postgres:17] [python:3.13-slim]"; exit 64; }
auth="$1"; db="${2:-postgres:17}"; py="${3:-python:3.13-slim}"
here="$(cd "$(dirname "$0")" && pwd)"
docker image inspect "$auth" "$db" "$py" >/dev/null
suffix="$(openssl rand -hex 8)"
net="spark-native-code-$suffix"
net_id=""; pg_id=""; api_id=""; probe_id=""; idp_id=""; bank_probe_id=""
bank_admin=""; bank_secret=""; bank_enc=""; bankargs=()
pw=""; jwt=""; key=""; tlsdir=""; tlsargs=(); probetlsargs=(); scheme=http
cleanup() {
  local rc=$?
  trap - EXIT
  if [[ "$rc" != 0 && -n "$api_id" ]]; then
    # Only this disposable, synthetic Auth container's error lines. Redact
    # every generated fixture secret plus URI-shaped values before printing.
    docker inspect --format 'Auth fixture: status={{.State.Status}} exit={{.State.ExitCode}}' "$api_id" 2>/dev/null || true
    docker logs --tail 80 "$api_id" 2>&1 | while IFS= read -r line; do
      if [[ "$line" =~ [Ee][Rr][Rr][Oo][Rr]|[Ff][Aa][Tt][Aa][Ll]|[Pp][Aa][Nn][Ii][Cc]|[Ff][Aa][Ii][Ll][Ee][Dd] ]]; then
        [[ -z "$pw" ]] || line="${line//"$pw"/[REDACTED]}"
        [[ -z "$jwt" ]] || line="${line//"$jwt"/[REDACTED]}"
        [[ -z "$key" ]] || line="${line//"$key"/[REDACTED]}"
        [[ -z "$bank_admin" ]] || line="${line//"$bank_admin"/[REDACTED]}"
        [[ -z "$bank_secret" ]] || line="${line//"$bank_secret"/[REDACTED]}"
        [[ -z "$bank_enc" ]] || line="${line//"$bank_enc"/[REDACTED]}"
        printf '%s\n' "$line" | sed -E 's#([a-zA-Z][a-zA-Z0-9+.-]*://)[^[:space:]",;]+#[REDACTED-URI]#g'
      fi
    done || true
  fi
  for id in "$bank_probe_id" "$idp_id" "$probe_id" "$api_id" "$pg_id"; do
    [[ -z "$id" ]] || docker rm -f -v "$id" >/dev/null 2>&1 || true
  done
  [[ -z "$net_id" ]] || docker network rm "$net_id" >/dev/null 2>&1 || true
  if [[ -n "$tlsdir" && "$tlsdir" == /tmp/spark-auth-tls-fixture-* && -d "$tlsdir" ]]; then rm -rf -- "$tlsdir"; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
net_id="$(docker network create --internal "$net")"
pw="$(openssl rand -hex 24)"
jwt="$(openssl rand -hex 32)"
key="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
pg_id="$(docker create --pull=never --name "$net-db" --network "$net_id" --network-alias db --memory 1g \
  -e "POSTGRES_PASSWORD=$pw" "$db")"
docker start "$pg_id" >/dev/null
for i in $(seq 1 60); do
  docker exec "$pg_id" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break
  sleep 2
done
docker exec "$pg_id" pg_isready -h 127.0.0.1 -U postgres >/dev/null
docker exec -i "$pg_id" psql -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE SCHEMA IF NOT EXISTS auth;
ALTER ROLE postgres SET search_path TO auth, public;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
SQL

if [[ "${TEST_SPARK_AUTH_TLS:-false}" == true ]]; then
  scheme=https
  tlsdir="$(mktemp -d /tmp/spark-auth-tls-fixture-XXXXXXXX)"
  pki="$here/../../security/internal_pki.py"
  python3 "$pki" init-ca "$tlsdir/ca"
  python3 "$pki" csr "$tlsdir/csr" --name spark-auth --dns api --dns auth --dns localhost
  python3 "$pki" issue "$tlsdir/ca" "$tlsdir/csr/service.csr" "$tlsdir/issued" --purpose server --days 1 --dns api --dns auth --dns localhost
  mkdir -m 755 "$tlsdir/runtime"
  install -m 644 "$tlsdir/ca/ca.crt" "$tlsdir/runtime/ca.crt"
  install -m 644 "$tlsdir/issued/service.crt" "$tlsdir/runtime/service.crt"
  # The fixture runs the approved pinned Auth image. Put the key in a private
  # mount; its runtime UID is unknown, so grant read via Docker root for the
  # disposable TLS fixture only. No production key or user data exists here.
  install -m 600 "$tlsdir/csr/service.key" "$tlsdir/runtime/service.key"
  tlsargs=(--user 0:0 -v "$tlsdir/runtime:/run/spark-auth-tls:ro" -e SPARK_AUTH_TLS_REQUIRED=true -e SPARK_AUTH_TLS_CERT_FILE=/run/spark-auth-tls/service.crt -e SPARK_AUTH_TLS_KEY_FILE=/run/spark-auth-tls/service.key)
  probetlsargs=(-v "$tlsdir/runtime/ca.crt:/fixture/ca.crt:ro" -e TEST_SPARK_AUTH_TLS=true)
fi
if [[ "${TEST_SPARK_BANK_SSO:-false}" == true ]]; then
  [[ "$scheme" == https && -d "$tlsdir" ]] || { echo "Bank SSO fixture requires TLS"; exit 1; }
  bank_admin="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
  bank_enc="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
  bank_secret="$(openssl rand -hex 32)"
  bankhere="$here/../bank-sso"
  mkdir -m 700 "$tlsdir/idp"
  python3 "$pki" csr "$tlsdir/idp-csr" --name spark-bank-fixture --dns idp
  python3 "$pki" issue "$tlsdir/ca" "$tlsdir/idp-csr/service.csr" "$tlsdir/idp-issued" --purpose server --days 1 --dns idp
  install -m 644 "$tlsdir/idp-issued/service.crt" "$tlsdir/idp/idp.crt"
  install -m 600 "$tlsdir/idp-csr/service.key" "$tlsdir/idp/idp.key"
  openssl genrsa -traditional -out "$tlsdir/idp/sign.pem" 2048 >/dev/null 2>&1
  openssl rsa -in "$tlsdir/idp/sign.pem" -traditional -outform DER -out "$tlsdir/idp/sign.der" >/dev/null 2>&1
  chmod 600 "$tlsdir/idp/sign.der"
  idp_id="$(docker create --pull=never --name "$net-bank-idp" --network "$net_id" --network-alias idp --memory 128m \
    --user 0:0 -v "$tlsdir/idp:/fixture:ro" -v "$bankhere/fixture_idp.py:/mock.py:ro" \
    -e "TEST_BANK_CLIENT_SECRET=$bank_secret" --entrypoint python3 "$py" -B /mock.py)"
  docker start "$idp_id" >/dev/null
  bankargs=(-e SPARK_BANK_SSO_ISSUER=https://idp:9443 -e SPARK_BANK_SSO_CLIENT_ID=spark-fixture -e "SPARK_BANK_SSO_ADMIN_KEY=$bank_admin" -e "SPARK_BANK_SSO_ENCRYPTION_KEY=$bank_enc" -e SSL_CERT_FILE=/run/spark-auth-tls/ca.crt)
fi
api_id="$(docker create --pull=never --name "$net-api" --network "$net_id" --network-alias api --memory 1g \
  "${tlsargs[@]}" "${bankargs[@]}" -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e "API_EXTERNAL_URL=$scheme://api:9999" \
  -e "GOTRUE_SITE_URL=$scheme://api:9999" -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_NAMESPACE=auth \
  -e "GOTRUE_DB_DATABASE_URL=postgres://postgres:$pw@db:5432/postgres?sslmode=disable" \
  -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated \
  -e "GOTRUE_JWT_SECRET=$jwt" -e GOTRUE_JWT_EXP=3600 \
  -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true -e GOTRUE_PASSWORD_MIN_LENGTH=8 \
  -e GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true \
  -e GOTRUE_MFA_TOTP_ENROLL_ENABLED=true -e GOTRUE_MFA_TOTP_VERIFY_ENABLED=true \
  -e SPARK_NATIVE_PASSWORD_CODE_ENABLED=true -e SPARK_NATIVE_PASSWORD_CODE_CLIENT=spark-test-browser \
  -e SPARK_NATIVE_PASSWORD_CODE_REDIRECT=https://spark.invalid/auth/callback \
  -e "SPARK_NATIVE_PASSWORD_CODE_KEY=$key" "$auth")"
docker start "$api_id" >/dev/null

# Confirm actual health from the isolated network and candidate migration, never
# fetching/pulling dependencies or accepting an externally supplied API URL.
ready=false
for i in $(seq 1 60); do
  if docker exec "$pg_id" psql -U postgres -Atc "select to_regclass('auth.spark_password_codes') is not null" | grep -qx t; then ready=true; break; fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$api_id" 2>/dev/null)" == true ]] || break
  sleep 2
done
[[ "$ready" == true ]] || { echo "FAIL: native code migration not ready"; exit 1; }
access="$(docker exec "$pg_id" psql -U postgres -At -v ON_ERROR_STOP=1 -c "select coalesce(bool_and(not has_table_privilege(rolname,'auth.spark_password_codes','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')),false) from pg_roles where rolname in ('anon','authenticated','service_role')")"
[[ "$access" == t ]] || { echo "FAIL: role privilege on native code table"; exit 1; }
acl="$(docker exec "$pg_id" psql -U postgres -At -v ON_ERROR_STOP=1 -c "select relrowsecurity and not exists(select 1 from aclexplode(coalesce(relacl,acldefault('r',relowner))) where grantee=0) from pg_class where oid='auth.spark_password_codes'::regclass")"
[[ "$acl" == t ]] || { echo "FAIL: RLS/PUBLIC ACL on native code table"; exit 1; }
echo "Native-code migration and ACL: PASS"

probe_id="$(docker create --pull=never -i --name "$net-probe" --network "$net_id" --memory 256m \
  "${probetlsargs[@]}" -e "TEST_NATIVE_PASSWORD_CODE_KEY=$key" -e "TEST_SPARK_BANK_SSO=${TEST_SPARK_BANK_SSO:-false}" -e "TEST_COMBINED_NATIVE_MFA=${TEST_COMBINED_NATIVE_MFA:-false}" -e "TEST_SPARK_L2_ARGON2=${TEST_SPARK_L2_ARGON2:-false}" --entrypoint python3 "$py" -B -)"
docker start -a -i "$probe_id" <"$here/probe.py"
[[ "$(docker inspect --format '{{.State.ExitCode}}' "$probe_id")" == 0 ]] || { echo "FAIL: native code HTTP probe"; exit 1; }
if [[ "${TEST_SPARK_L2_ARGON2:-false}" == "true" ]]; then
  # Only an aggregate boolean; never print stored password hashes.
  [[ "$(docker exec "$pg_id" psql -U postgres -Atc "select count(*)>0 and bool_and(left(encrypted_password,10)=concat(chr(36),'argon2id',chr(36))) from auth.users where encrypted_password is not null")" == t ]] || { echo "FAIL: Argon2id storage format"; exit 1; }
  echo "ARGON2ID_NATIVE_STORAGE_AND_LONG_PASSWORD_PASS"
fi
if [[ "${TEST_SPARK_AUTH_TLS:-false}" == true ]]; then
  docker exec "$api_id" /usr/local/bin/spark-auth-health
  echo "AUTH_TLS_STRICT_HEALTH_PASS"
fi
if [[ "${TEST_SPARK_BANK_SSO:-false}" == true ]]; then
  docker exec -i "$pg_id" psql -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
DO $spark$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN; END IF; END $spark$;
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,is_active boolean NOT NULL,account_status text NOT NULL,mfa_method text);
CREATE TABLE public.custom_mfa_factors(user_id uuid,factor_type text,factor_status text);
CREATE SCHEMA IF NOT EXISTS private;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $sql$ SELECT coalesce(current_setting('request.jwt.claims',true),'{}')::jsonb $sql$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $sql$ SELECT (auth.jwt()->>'sub')::uuid $sql$;
CREATE FUNCTION private.evaluate_current_auth_access() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $sql$ SELECT jsonb_build_object('access_level','FULL','reason_code','AUTHORIZED','mfa_required',false,'is_admin',true) $sql$;
CREATE FUNCTION private.has_active_login_sms_mfa_grant_impl(uuid,uuid) RETURNS boolean LANGUAGE sql STABLE AS $sql$ SELECT false $sql$;
SQL
  docker exec -i "$pg_id" psql -U postgres -d postgres -v ON_ERROR_STOP=1 >/dev/null <"$here/../../../supabase/migrations/20261227190000_bank_sso_profile_admission.sql"
  docker cp "$probe_id:/tmp/spark-bank-fixture.json" "$tlsdir/bank-user.json"
  chmod 600 "$tlsdir/bank-user.json"
  actor="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["id"])' "$tlsdir/bank-user.json")"
  # The fixture has a deliberately minimal evaluator; substitute only the two fingerprint constants in this disposable copy.
  fingerprint="$(docker exec "$pg_id" psql -U postgres -Atc "select encode(sha256(convert_to(rtrim(pg_get_functiondef('private.evaluate_current_auth_access()'::regprocedure),chr(13)||chr(10)),'UTF8')),'hex')")"
  [[ "$fingerprint" =~ ^[0-9a-f]{64}$ ]]
  sed -e "s/b8bad8049fac2d4a970d49fc43bb43c062d1887994ca1338f6eb947f00285bc6/$fingerprint/g" -e "s/30322ae6def83d5b822168c0eec25611e6c2e897abac29c8f0c954d54915af42/$fingerprint/g" "$bankhere/mandatory_local_mfa.sql" | docker exec -i "$pg_id" psql -U postgres -v ON_ERROR_STOP=1 >/dev/null
  [[ "$actor" =~ ^[0-9a-f-]{36}$ ]] || { echo "Missing synthetic user"; exit 1; }
  docker exec "$pg_id" psql -U postgres -v ON_ERROR_STOP=1 -c "insert into public.profiles values ('$actor',true,'ACTIVE','totp')" >/dev/null
  [[ "$(docker exec "$pg_id" psql -U postgres -Atc "select count(*)=4 and bool_and(relrowsecurity) from pg_class where oid in ('auth.spark_bank_sso_config'::regclass,'auth.spark_bank_sso_links'::regclass,'auth.spark_bank_sso_flows'::regclass,'auth.spark_bank_sso_sessions'::regclass)")" == t ]]
  bank_probe_id="$(docker create --pull=never -i --name "$net-bank-probe" --network "$net_id" --memory 256m \
    "${probetlsargs[@]}" --user 0:0 -v "$tlsdir/bank-user.json:/fixture/bank-user.json:ro" -e "TEST_BANK_ADMIN_KEY=$bank_admin" -e "TEST_BANK_CLIENT_SECRET=$bank_secret" -e "TEST_BANK_ACTOR=$actor" --entrypoint python3 "$py" -B -)"
  docker start -a -i "$bank_probe_id" <"$bankhere/runtime_probe.py"
  [[ "$(docker inspect --format '{{.State.ExitCode}}' "$bank_probe_id")" == 0 ]] || { echo "FAIL: bank OIDC runtime"; exit 1; }
  docker cp "$bank_probe_id:/tmp/sso-claims.json" "$tlsdir/sso-claims.json"
  before="$(python3 -c 'import json,sys;print(json.dumps(json.load(open(sys.argv[1]))["before"]))' "$tlsdir/sso-claims.json")"
  after="$(python3 -c 'import json,sys;print(json.dumps(json.load(open(sys.argv[1]))["after"]))' "$tlsdir/sso-claims.json")"
  docker exec -i "$pg_id" psql -U postgres -v ON_ERROR_STOP=1 -v before="$before" -v after="$after" <<'SQL'
BEGIN;
SELECT set_config('request.jwt.claims', :'before', true) IS NOT NULL AS fixture_loaded \gset
SELECT (private.evaluate_current_auth_access()->>'access_level'='RESTRICTED' AND private.evaluate_current_auth_access()->>'next_step'='verify_mfa') AS restricted \gset
\if :restricted
\echo BANK_SSO_BEFORE_MFA_DENIED
\else
\quit 5
\endif
SELECT set_config('request.jwt.claims', :'after', true) IS NOT NULL AS fixture_loaded \gset
SELECT private.evaluate_current_auth_access()->>'access_level'='FULL' AS full_access \gset
\if :full_access
\echo BANK_SSO_AFTER_LOCAL_MFA_FULL
\else
\quit 6
\endif
ROLLBACK;
SQL
fi
echo "Disposable native code backend acceptance complete (not ASVS certification)."
