#!/usr/bin/env bash
# Disposable exact reviewed SMS login/OTP/grant acceptance; NOT canonical FULL.
# Never connect a live database, volume, token or reviewed catalog from elsewhere.
set -euo pipefail
[[ $# == 4 || $# == 5 ]] || { echo "Usage: $0 AUTH_CANDIDATE_IMAGE POSTGRES17_IMAGE POSTGREST_IMAGE REVIEWED_CATALOG_EXPORT [REVIEWED_CANONICAL_EXPORT]"; exit 64; }
authimg="$1"; dbimg="$2"; restimg="$3"; reviewed="$(realpath -e -- "$4")"
[[ -f "$reviewed" ]] || exit 65
canonical=""
if [[ $# == 5 ]]; then canonical="$(realpath -e -- "$5")"; [[ -f "$canonical" ]] || exit 65; fi
staged="${SPARK_TEST_STAGED_CUTOVER:-0}"
[[ "$staged" == 0 || ( "$staged" == 1 && -n "$canonical" ) ]] || { echo "Staged cutover requires canonical 13-function fixture"; exit 65; }
pythonimg="$(printenv SPARK_TEST_PYTHON_IMAGE || true)"
[[ -n "$pythonimg" ]] || pythonimg=spark-scanner-local:v3
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
docker image inspect "$authimg" "$dbimg" "$restimg" "$pythonimg" >/dev/null
suffix="$(openssl rand -hex 6)"
net="spark-sms-login-fixture-$suffix"; pg="$net-db"; api="$net-api"; rest="$net-rest"
cleanup() {
 rc=$?
 if (( rc != 0 )); then
   for name in "$pg" "$api" "$rest"; do
     if [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.fixture"}}' "$name" 2>/dev/null || true)" == 1 ]]; then
       docker inspect -f 'fixture={{.Name}} state={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$name" 2>/dev/null || true
       docker logs --tail 20 "$name" 2>&1 | sed -e "s/$pw/[fixture-password]/g" -e "s/$jwt/[fixture-JWT-secret]/g" || true
     fi
   done
 fi
 docker rm -f -v "$rest" "$api" "$pg" >/dev/null 2>&1 || true
 docker network rm "$net" >/dev/null 2>&1 || true
}
pw="$(openssl rand -hex 24)"; jwt="$(openssl rand -hex 32)"
trap cleanup EXIT
docker network create --internal --label spark.asvs.fixture=1 "$net" >/dev/null
[[ "$(docker network inspect -f '{{.Internal}}' "$net")" == true ]] || exit 66
run(){ docker run --pull=never --label spark.asvs.fixture=1 --network "$net" "$@"; }
run -d --name "$pg" --network-alias db --memory 1g -e "POSTGRES_PASSWORD=$pw" "$dbimg" >/dev/null
for i in $(seq 1 60); do docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 2; done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null
echo SMS_FIXTURE_DB_READY
# Real native Auth DB role, not postgres superuser and not service_role.
docker exec -i "$pg" psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<SQL >/dev/null
CREATE ROLE supabase_auth_admin LOGIN CREATEROLE PASSWORD '$pw';
CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
ALTER ROLE supabase_auth_admin SET search_path TO auth,public;
GRANT CREATE ON DATABASE postgres TO supabase_auth_admin;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO supabase_auth_admin;
GRANT USAGE,CREATE ON SCHEMA public TO supabase_auth_admin;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA extensions TO supabase_auth_admin;
SQL
[[ "$(docker exec "$pg" psql -U postgres -Atc "SELECT rolsuper FROM pg_roles WHERE rolname='supabase_auth_admin'")" == f ]]
run -d --name "$api" --network-alias api --memory 1g \
 -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://api:9999 \
 -e GOTRUE_SITE_URL=http://api:9999 -e GOTRUE_DB_DRIVER=postgres \
 -e "GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:$pw@db:5432/postgres?sslmode=disable" \
 -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_DB_NAMESPACE=auth \
 -e "GOTRUE_JWT_SECRET=$jwt" -e GOTRUE_JWT_EXP=3600 \
 -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true \
 -e GOTRUE_PASSWORD_MIN_LENGTH=8 -e GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true \
 "$authimg" >/dev/null
run --rm --entrypoint python3 "$pythonimg" -B -c 'import urllib.request,time
for i in range(90):
 try:
  if urllib.request.urlopen("http://api:9999/health",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Native Auth readiness failed")'
docker exec "$pg" psql -U postgres -Atc "SELECT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='auth.sessions'::regclass AND attname='spark_auth_generation' AND NOT attisdropped)" | grep -qx t
echo SMS_FIXTURE_NATIVE_AUTH_READY
docker exec "$pg" psql -U postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE postgres SET spark.sms_exchange_fixture='enabled';" >/dev/null

docker exec -i "$pg" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -f - <"$here/sms_login_fixture_schema.sql" >/dev/null
docker exec "$pg" psql -U postgres -v ON_ERROR_STOP=1 -c "ALTER ROLE authenticator PASSWORD '$pw';" >/dev/null
# Extract four EXACT reviewed functions locally without storing their definitions
# in source control or printing the exported catalog. SHA-256 rejects drift.
docker run --rm --pull=never --network none \
 -v "$reviewed:/reviewed.sql:ro" -v "$here/extract_sms_reviewed_login.py:/extract.py:ro" \
 --entrypoint python3 "$pythonimg" -B /extract.py /reviewed.sql --restore-verified \
 | docker exec -i "$pg" psql -U postgres -v ON_ERROR_STOP=1 -f - >/dev/null
docker exec -i "$pg" psql -U postgres -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
REVOKE ALL ON FUNCTION public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.create_sms_mfa_challenge_v3(uuid,uuid,text,text,text) FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.create_sms_mfa_challenge_v3(uuid,uuid,text,text,text) TO service_role;
REVOKE ALL ON FUNCTION public.has_active_login_sms_mfa_grant(uuid,uuid),private.has_active_login_sms_mfa_grant_impl(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.has_active_login_sms_mfa_grant(uuid,uuid),private.has_active_login_sms_mfa_grant_impl(uuid,uuid) TO authenticated;
SQL
echo SMS_FIXTURE_EXACT_REVIEWED_FUNCTIONS_READY
docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/20261225080000_asvs_live_session_guard.sql" >/dev/null
if [[ "$staged" == 0 ]]; then
 for migration in "$here/live_generation_guard.sql" "$here/sms_exchange_candidate.sql" "$here/sms_exchange_fixture_only.sql"; do
  docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - <"$migration" >/dev/null
 done
fi
if [[ -n "$canonical" ]]; then
 docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - <"$here/sms_canonical_fixture_schema.sql" >/dev/null
 docker run --rm --pull=never --network none \
   -v "$canonical:/reviewed.sql:ro" -v "$here/extract_sms_reviewed_canonical.py:/extract.py:ro" \
   --entrypoint python3 "$pythonimg" -B /extract.py /reviewed.sql --restore-verified \
   | docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - >/dev/null
 docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - <"$here/sms_canonical_fixture_acl.sql" >/dev/null
 echo SMS_FIXTURE_EXACT_CANONICAL_BYTES_PRESERVED
 echo SMS_FIXTURE_EXACT_CANONICAL_FUNCTIONS_READY
fi
if [[ "$staged" == 1 ]]; then
 release="$here/release/20261226190000_native_mfa_generation_cutover.sql"
 if docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - <"$release" >/dev/null 2>&1; then
  echo "ERROR: staged cutover accepted without explicit marker"; exit 67
 fi
 echo SMS_FIXTURE_CUTOVER_MARKER_REQUIRED
 docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 \
  -c "SET LOCAL spark.mfa_generation_cutover='approved'" -f - <"$release" >/dev/null
 docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - <"$here/sms_exchange_fixture_only.sql" >/dev/null
 echo SMS_FIXTURE_STAGED_RELEASE_SQL_PASSED
fi
echo SMS_FIXTURE_STAGED_SQL_READY
run -d --name "$rest" --network-alias rest --memory 512m \
 -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" \
 -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" \
 "$restimg" >/dev/null
run --rm --entrypoint python3 "$pythonimg" -B -c 'import urllib.request,urllib.error,time
for i in range(60):
 try:
  if urllib.request.urlopen("http://rest:3000/",timeout=3).status==200: break
 except urllib.error.HTTPError as error:
  if error.code in (401,403): break
 except Exception: pass
 time.sleep(2)
else: raise SystemExit("Native REST readiness failed")'
service="$(run --rm -e "FIXTURE_JWT_SECRET=$jwt" --entrypoint python3 "$pythonimg" -B -c 'import os,json,time,base64,hmac,hashlib
def b64(x):return base64.urlsafe_b64encode(x).rstrip(b"=")
raw=b64(b"{\"alg\":\"HS256\",\"typ\":\"JWT\"}")+b"."+b64(json.dumps({"role":"service_role","aud":"authenticated","exp":int(time.time())+1800}).encode())
print((raw+b"."+b64(hmac.new(os.environ["FIXTURE_JWT_SECRET"].encode(),raw,hashlib.sha256).digest())).decode())')"
if [[ -n "$canonical" ]]; then
 run --rm -i -e "TEST_SERVICE=$service" -e TEST_SMS_GRANT_ONLY=0 --entrypoint python3 "$pythonimg" -B - <"$here/sms_exchange_probe.py"
 echo SMS_NATIVE_CANONICAL_LOGIN_ENROLLMENT_COMPLETE
else
 run --rm -i -e "TEST_SERVICE=$service" -e TEST_SMS_GRANT_ONLY=1 --entrypoint python3 "$pythonimg" -B - <"$here/sms_exchange_probe.py"
 echo SMS_NATIVE_LOGIN_GRANT_ONLY_COMPLETE
fi
