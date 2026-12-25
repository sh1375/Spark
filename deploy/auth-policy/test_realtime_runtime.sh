#!/usr/bin/env bash
# No production network, volumes, user records or secrets are used.
set -euo pipefail
[[ $# == 5 || $# == 6 ]] || { echo "Usage: $0 AUTH_IMAGE POSTGRES_IMAGE POSTGREST_IMAGE REALTIME_IMAGE STORAGE_IMAGE [DENO_IMAGE]"; exit 64; }
auth="$1"; db="$2"; restimg="$3"; rtimg="$4"; storageimg="$5"; denoimg="${6:-}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
docker image inspect "$auth" "$db" "$restimg" "$rtimg" "$storageimg" spark-scanner-local:v3 >/dev/null
suffix="$(openssl rand -hex 5)"
net="spark-session-check-$suffix"; pg="$net-db"; api="$net-api"; rest="$net-rest"; rt="$net-rt"; storage="$net-storage"; guard="$net-guard"
cleanup() {
  rc=$?; if test "$rc" != 0; then for name in "$api" "$rt" "$storage" "$guard" "$rest"; do if docker container inspect "$name" >/dev/null 2>&1; then echo "Fixture diagnostic: $name" >&2; docker logs --tail 15 "$name" 2>&1 || true; fi; done; fi
  docker rm -f -v "$guard" "$rt" "$storage" "$rest" "$api" "$pg" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create --internal "$net" >/dev/null
pw="$(openssl rand -hex 24)"
jwt="$(openssl rand -hex 32)"
echo FIXTURE_DB_START
vendor=0
if [[ "$db" == supabase/postgres:* ]]; then
 vendor=1
 docker run -d --name "$pg" --network "$net" --network-alias db --memory 2g --shm-size 256m \
 -e POSTGRES_HOST=/var/run/postgresql -e PGPORT=5432 -e POSTGRES_PORT=5432 \
 -e "PGPASSWORD=$pw" -e "POSTGRES_PASSWORD=$pw" -e PGDATABASE=postgres -e POSTGRES_DB=postgres \
 -e "JWT_SECRET=$jwt" -e JWT_EXP=3600 -e PGDATA=/var/lib/postgresql/data \
 "$db" postgres -c config_file=/etc/postgresql/postgresql.conf -c wal_level=logical -c log_min_messages=warning >/dev/null
else
 docker run -d --name "$pg" --network "$net" --network-alias db --memory 1g -e "POSTGRES_PASSWORD=$pw" "$db" -c wal_level=logical >/dev/null
fi
for i in $(seq 1 60); do docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 2; done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null
db_admin=postgres
if [[ "$(docker exec "$pg" psql -U postgres -d postgres -XAtc "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" != t ]]; then db_admin=supabase_admin; fi
[[ "$(docker exec "$pg" psql -U "$db_admin" -d postgres -XAtc "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" == t ]]
# Verify logical decoding works, not merely that wal_level is logical.
docker exec "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 -c "SELECT pg_create_logical_replication_slot('spark_fixture_probe','wal2json');" -c "SELECT pg_drop_replication_slot('spark_fixture_probe');" >/dev/null
echo FIXTURE_WAL2JSON_PASS
auth_user=postgres
if [[ "$vendor" == 1 ]]; then
 auth_user=supabase_auth_admin
 docker exec -i "$pg" psql -U "$db_admin" -d postgres -v ON_ERROR_STOP=1 <<SQL
ALTER ROLE supabase_auth_admin PASSWORD '$pw';
ALTER SCHEMA auth OWNER TO supabase_auth_admin;
DO \$owners\$
DECLARE signature text;
BEGIN
 FOREACH signature IN ARRAY ARRAY['auth.jwt()','auth.uid()','auth.role()','auth.email()'] LOOP
   IF to_regprocedure(signature) IS NOT NULL THEN
     EXECUTE format('ALTER FUNCTION %s OWNER TO supabase_auth_admin',to_regprocedure(signature));
   END IF;
 END LOOP;
END \$owners\$;
SQL
else
 docker exec "$pg" psql -U "$db_admin" -d postgres -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA IF NOT EXISTS auth; ALTER ROLE postgres SET search_path TO auth, public;' >/dev/null
fi
echo FIXTURE_AUTH_START
docker run -d --name "$api" --network "$net" --network-alias api --memory 1g \
  -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://api:9999 \
  -e GOTRUE_SITE_URL=http://api:9999 -e GOTRUE_DB_DRIVER=postgres \
  -e "GOTRUE_DB_DATABASE_URL=postgres://$auth_user:$pw@db:5432/postgres?sslmode=disable" \
  -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_DB_NAMESPACE=auth -e "GOTRUE_JWT_SECRET=$jwt" -e GOTRUE_JWT_EXP=3600 \
  -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true \
  -e GOTRUE_PASSWORD_MIN_LENGTH=8 -e GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true \
  "$auth" >/dev/null

# Wait for migrations in the isolated GoTrue instance. No production service is touched.
for i in $(seq 1 60); do
  if docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('auth.sessions') is not null and to_regclass('auth.refresh_tokens') is not null" | grep -qx t; then break; fi
  sleep 2
done
docker run --rm --network "$net" --entrypoint python3 spark-scanner-local:v3 -B -c 'import urllib.request,time
for i in range(60):
 try:
  if urllib.request.urlopen("http://api:9999/health",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Auth startup failed")'
echo FIXTURE_AUTH_READY
# Native auth and refresh token tables are real; small Spark fixtures model the production contract.
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator NOINHERIT LOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin LOGIN CREATEROLE; END IF;
END $$;
GRANT anon, authenticated, service_role TO authenticator,supabase_storage_admin;
CREATE SCHEMA IF NOT EXISTS storage AUTHORIZATION supabase_storage_admin;
ALTER SCHEMA storage OWNER TO supabase_storage_admin;
GRANT USAGE ON SCHEMA auth TO supabase_storage_admin;
DO $block$ BEGIN
 IF to_regprocedure('auth.jwt()') IS NULL THEN
   EXECUTE 'CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE SQL STABLE AS $f$ SELECT COALESCE(NULLIF(current_setting(''request.jwt.claims'',true),''''),''{}'')::jsonb $f$';
 END IF;
 IF to_regprocedure('auth.uid()') IS NULL THEN
   EXECUTE 'CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL STABLE AS $f$ SELECT NULLIF(auth.jwt()->>''sub'','''')::uuid $f$';
 END IF;
 IF to_regprocedure('auth.role()') IS NULL THEN
   EXECUTE 'CREATE FUNCTION auth.role() RETURNS text LANGUAGE SQL STABLE AS $f$ SELECT auth.jwt()->>''role'' $f$';
 END IF;
END $block$;
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,full_name text,account_status text,is_active boolean,profile_completion_status text,registration_source text,auth_epoch bigint DEFAULT 0,is_admin boolean DEFAULT false,is_security_admin boolean DEFAULT false);
CREATE TABLE public.session_security_state(session_id uuid PRIMARY KEY,user_id uuid,auth_epoch bigint,idle_expiry_at timestamptz,absolute_expiry_at timestamptz,revoked_at timestamptz,revoke_reason text);
CREATE TABLE public.security_audit_events(actor_user_id uuid,target_user_id uuid,event_type text,event_category text,severity text,result text,metadata jsonb);
CREATE TABLE public.session_probe(id int PRIMARY KEY);
INSERT INTO public.session_probe VALUES(1);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_security_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_probe ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.session_probe TO authenticated;
GRANT INSERT,SELECT ON public.session_probe TO service_role;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN
   ALTER PUBLICATION supabase_realtime ADD TABLE public.session_probe;
 ELSE
   CREATE PUBLICATION supabase_realtime FOR TABLE public.session_probe;
 END IF;
END $$;
GRANT ALL ON public.profiles TO service_role;
CREATE POLICY probe_read ON public.session_probe TO authenticated USING(true);

CREATE OR REPLACE FUNCTION public.revoke_all_sessions(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int;
BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='all_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL;
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_all_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_all_sessions(uuid) TO service_role;
CREATE FUNCTION public.revoke_session_security_state(p_session_id uuid,p_user_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated int; BEGIN
 IF p_session_id IS NULL OR p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason=COALESCE(p_reason,'user_revoke') WHERE session_id=p_session_id AND user_id=p_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','NOT_FOUND'); END IF;
 RETURN jsonb_build_object('ok',true);
END;
$function$;
CREATE FUNCTION public.revoke_other_sessions(p_user_id uuid,p_keep_session_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int; BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='other_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL AND (p_keep_session_id IS NULL OR session_id <> p_keep_session_id);
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
CREATE FUNCTION public.admin_revoke_user_session(p_admin_user_id uuid,p_target_user_id uuid,p_session_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated integer;
BEGIN
 IF p_admin_user_id IS NULL OR p_target_user_id IS NULL OR p_session_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_admin_user_id AND is_security_admin IS TRUE AND is_active IS TRUE AND account_status = 'ACTIVE') THEN RETURN jsonb_build_object('ok',false,'error','ADMIN_ROLE_REQUIRED'); END IF;
 UPDATE public.session_security_state SET revoked_at = now(), revoke_reason = COALESCE(p_reason,'admin_revoke') WHERE session_id = p_session_id AND user_id = p_target_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','SESSION_NOT_FOUND_OR_ALREADY_REVOKED'); END IF;
 INSERT INTO public.security_audit_events(actor_user_id,target_user_id,event_type,event_category,severity,result,metadata)
 VALUES(p_admin_user_id,p_target_user_id,'admin_session_revoke','session','warning','success',jsonb_build_object('session_id',p_session_id,'reason',p_reason));
 RETURN jsonb_build_object('ok',true);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) TO service_role;
-- Exact native revoke migration checks production owner postgres and requires
-- sufficient native and app table permissions; prepare these only in this fixture.
GRANT USAGE,CREATE ON SCHEMA public TO postgres;
ALTER TABLE public.profiles OWNER TO postgres;
ALTER TABLE public.session_security_state OWNER TO postgres;
ALTER TABLE public.security_audit_events OWNER TO postgres;
ALTER FUNCTION public.revoke_all_sessions(uuid) OWNER TO postgres;
ALTER FUNCTION public.revoke_session_security_state(uuid,uuid,text) OWNER TO postgres;
ALTER FUNCTION public.revoke_other_sessions(uuid,uuid) OWNER TO postgres;
ALTER FUNCTION public.admin_revoke_user_session(uuid,uuid,uuid,text) OWNER TO postgres;
GRANT USAGE ON SCHEMA auth TO postgres;
GRANT SELECT,DELETE ON auth.sessions TO postgres;
SQL
docker exec "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 -c "ALTER ROLE authenticator PASSWORD '$pw'; ALTER ROLE supabase_storage_admin PASSWORD '$pw';" >/dev/null
# Create actual storage runtime before applying restrictive RLS, not dummy tables.
mint() {
  docker run --rm --network "$net" -e "TEST_JWT_SECRET=$jwt" -e "TEST_ROLE=$1" --entrypoint python3 spark-scanner-local:v3 -B -c 'import json,base64,hmac,hashlib,time,os
def enc(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
a=enc(json.dumps({"alg":"HS256","typ":"JWT"}).encode())+b"."+enc(json.dumps({"role":os.environ["TEST_ROLE"],"aud":"authenticated","exp":int(time.time())+1800}).encode())
print((a+b"."+enc(hmac.new(os.environ["TEST_JWT_SECRET"].encode(),a,hashlib.sha256).digest())).decode())'
}
anon="$(mint anon)"; service="$(mint service_role)"
docker run -d --name "$storage" --network "$net" --network-alias storage --memory 1g \
 -e "ANON_KEY=$anon" -e "SERVICE_KEY=$service" -e "AUTH_JWT_SECRET=$jwt" -e "PGRST_JWT_SECRET=$jwt" \
 -e "DATABASE_URL=postgres://supabase_storage_admin:$pw@db:5432/postgres" -e POSTGREST_URL=http://rest:3000 \
 -e STORAGE_PUBLIC_URL=http://storage:5000 -e FILE_SIZE_LIMIT=52428800 -e STORAGE_BACKEND=file \
 -e FILE_STORAGE_BACKEND_PATH=/tmp/spark-test-storage -e TENANT_ID=stub -e REGION=stub -e GLOBAL_S3_BUCKET=stub \
 -e IS_MULTITENANT=false -e ENABLE_IMAGE_TRANSFORMATION=false "$storageimg" >/dev/null
echo FIXTURE_STORAGE_WAIT
wait_storage() {
 docker run --rm --network "$net" --entrypoint python3 spark-scanner-local:v3 -B -c 'import urllib.request,time
for i in range(90):
 try:
  if urllib.request.urlopen("http://storage:5000/status",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Fixture Storage startup failed")'
}
wait_storage
docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('storage.objects') is not null and to_regclass('storage.buckets') is not null" | grep -qx t
# Stop ONLY the disposable Storage container after native migrations complete.
# This prevents its background migration/queue transactions from holding ShareLocks
# while the fixture adds policies and session guards.
docker stop -t 15 "$storage" >/dev/null
echo FIXTURE_STORAGE_POLICY
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated,service_role;
GRANT SELECT ON storage.objects,storage.buckets TO authenticated;
GRANT ALL ON storage.objects,storage.buckets TO service_role;
CREATE POLICY probe_storage_read ON storage.objects TO authenticated USING(true);
CREATE POLICY probe_buckets_read ON storage.buckets TO authenticated USING(true);
COMMIT;
SQL
echo FIXTURE_SESSION_MIGRATIONS
for m in 20261225080000_asvs_live_session_guard 20261225080001_asvs_revoke_native_sessions 20261225080002_asvs_targeted_native_revoke; do
  docker exec -i "$pg" psql -U "$db_admin" --single-transaction -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/$m.sql" >/dev/null
done
# Native tables and targeted revocation checks with synthetic data, rolled back.
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <"$root/tests/database/asvsTargetedNativeRevoke.sql" >/dev/null
echo TARGETED_NATIVE_SQL_PASS
# All grants/policies committed before any Storage request resumes.
docker start "$storage" >/dev/null
wait_storage
echo FIXTURE_STORAGE_READY
# Prove the actual PostgREST hook from the DB role setting, not a mock gateway.
echo FIXTURE_REST_START
docker run -d --name "$rest" --network "$net" --network-alias rest --memory 512m \
  -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" \
  "$restimg" >/dev/null
# Native v2.174.6 assumes standard Supabase roles and schemas (upstream
# dev/postgres/zb-supabase-schema.sql and tenant_schema/realtime/schema.sql).
# Create these ONLY inside the disposable plain PostgreSQL fixture before
# starting Realtime. Use its expected supabase_admin migration owner.
echo FIXTURE_REALTIME_BOOTSTRAP
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<SQL
DO \$\$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_admin') THEN CREATE ROLE supabase_admin LOGIN SUPERUSER; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_realtime_admin') THEN CREATE ROLE supabase_realtime_admin NOINHERIT NOLOGIN NOREPLICATION; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
END \$\$;
ALTER ROLE supabase_admin PASSWORD '$pw';
-- Required by upstream 20261029120000_revoke_schema_migrations_grants.ex. The
-- fixture does not need a dashboard login or any dashboard-user grants itself.
CREATE SCHEMA IF NOT EXISTS realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA IF NOT EXISTS _realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA IF NOT EXISTS extensions AUTHORIZATION supabase_admin;
GRANT anon,authenticated,service_role TO supabase_realtime_admin;
GRANT CREATE ON DATABASE postgres TO supabase_realtime_admin;
ALTER ROLE supabase_realtime_admin SET search_path=public,extensions,realtime;
GRANT SET ON PARAMETER log_min_messages TO supabase_realtime_admin;
GRANT CREATE,USAGE ON SCHEMA public TO supabase_realtime_admin;
GRANT USAGE ON SCHEMA extensions,auth TO supabase_realtime_admin;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO supabase_realtime_admin;
GRANT USAGE ON SCHEMA realtime TO postgres,anon,authenticated,service_role;
GRANT ALL ON SCHEMA realtime TO supabase_realtime_admin;
GRANT CREATE,USAGE ON SCHEMA _realtime TO supabase_realtime_admin;
SQL
# Start actual pinned Realtime on an isolated local tenant and a logical replication database.
echo FIXTURE_REALTIME_START
docker run -d --name "$rt" --network "$net" --network-alias realtime-dev.supabase-realtime --memory 1g \
 -e PORT=4000 -e DB_HOST=db -e DB_PORT=5432 -e DB_USER=supabase_admin -e "DB_PASSWORD=$pw" -e DB_NAME=postgres -e DB_IP_VERSION=ipv4 \
 -e 'DB_AFTER_CONNECT_QUERY=SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime -e "DB_ENC_KEY_GCM=$(openssl rand -hex 16)" \
 -e "API_JWT_SECRET=$jwt" -e "METRICS_JWT_SECRET=$jwt" -e "SECRET_KEY_BASE=$(openssl rand -hex 64)" \
 -e ERL_AFLAGS='-proto_dist inet_tcp' -e APP_NAME=realtime -e REGION=us-east-1 -e SEED_SELF_HOST=true -e SELF_HOST_TENANT_NAME=realtime-dev -e SELF_HOST_TENANT_DB_HOST=db -e SELF_HOST_TENANT_DB_PORT=5432 -e RUN_JANITOR=true \
 -e CLUSTER_STRATEGIES='' -e GEN_RPC_SOCKET_IP=127.0.0.1 -e RLIMIT_NOFILE=10000 \
 "$rtimg" >/dev/null
# Health requests activate tenant migrations; no external host ports or data.
docker run --rm -i --network "$net" -e "TEST_SERVICE=$service" --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import os,time,urllib.request,urllib.error
url="http://realtime-dev.supabase-realtime:4000/api/tenants/realtime-dev/health"
last="unknown"
for i in range(90):
    try:
        if urllib.request.urlopen(urllib.request.Request(url,headers={"Authorization":"Bearer "+os.environ["TEST_SERVICE"]}),timeout=3).status==200: break
    except urllib.error.HTTPError as error: last="HTTP "+str(error.code);time.sleep(2)
    except Exception as error: last=type(error).__name__;time.sleep(2)
else: raise SystemExit("Realtime tenant startup failed: "+last)
PY
for i in $(seq 1 60); do
  if docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('realtime.messages') is not null" | grep -qx t; then break; fi
  sleep 2
done
docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('realtime.messages') is not null" | grep -qx t
docker stop -t 15 "$rt" >/dev/null
echo FIXTURE_REALTIME_POLICY
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
-- Model a permissive topic policy constrained by the exact production live-session helper.
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA realtime TO authenticated;
GRANT SELECT,INSERT ON realtime.messages TO authenticated;
CREATE POLICY isolated_rt_probe_read ON realtime.messages FOR SELECT TO authenticated USING (public.spark_session_is_live_v1());
CREATE POLICY isolated_rt_probe_write ON realtime.messages FOR INSERT TO authenticated WITH CHECK (public.spark_session_is_live_v1());
COMMIT;
SQL
docker start "$rt" >/dev/null
# A successful first startup does not establish readiness after restart.
docker run --rm -i --network "$net" -e "TEST_SERVICE=$service" --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import os,time,urllib.request
for _ in range(90):
    try:
        req=urllib.request.Request('http://realtime-dev.supabase-realtime:4000/api/tenants/realtime-dev/health',headers={'Authorization':'Bearer '+os.environ['TEST_SERVICE']})
        if urllib.request.urlopen(req,timeout=3).status==200: break
    except Exception: time.sleep(2)
else: raise SystemExit('Realtime health after restart failed')
PY
echo FIXTURE_REALTIME_READY
guarded=0
if [[ -n "$denoimg" ]]; then
 docker image inspect "$denoimg" >/dev/null
 # This fixture represents only the production FULL RPC contract, not production user records.
 docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
 CREATE FUNCTION public.get_my_auth_access_state_v3() RETURNS jsonb
 LANGUAGE SQL STABLE AS $f$
 SELECT jsonb_build_object('has_session',true,'access_level','FULL','user_id',auth.uid(),'session_id',auth.jwt()->>'session_id')
 $f$;
 REVOKE ALL ON FUNCTION public.get_my_auth_access_state_v3() FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION public.get_my_auth_access_state_v3() TO authenticated;
SQL
 docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/20261225080003_asvs_realtime_authorize.sql"
 echo FIXTURE_GUARD_TYPECHECK
 docker run --rm --network "$net" -v "$root/deploy/realtime-guard:/guard:ro" --entrypoint deno "$denoimg" check --no-remote /guard/server.ts /guard/gate_test.ts
 echo FIXTURE_GUARD_UNIT_TESTS
 docker run --rm --network "$net" -v "$root/deploy/realtime-guard:/guard:ro" --entrypoint deno "$denoimg" test --no-remote /guard/gate_test.ts
 echo FIXTURE_GUARD_START
 docker run -d --name "$guard" --network "$net" --network-alias guard --memory 512m \
   -e "SPARK_RT_ANON_KEY=$anon" -e SPARK_RT_ORIGINS=http://fixture.invalid \
   -e SPARK_RT_AUTH_URL=http://rest:3000/rpc/spark_realtime_authorize_v1 \
   -e SPARK_RT_WEBSOCKET_UPSTREAM=http://realtime-dev.supabase-realtime:4000/socket/websocket \
   -e SPARK_RT_BROADCAST_UPSTREAM=http://realtime-dev.supabase-realtime:4000/api/broadcast \
   -e SPARK_RT_BIND_HOST=0.0.0.0 -v "$root/deploy/realtime-guard:/guard:ro" \
   --entrypoint deno "$denoimg" run --no-remote --allow-env --allow-net /guard/server.ts >/dev/null
 guarded=1
fi
docker run --rm -i --network "$net" -e "TEST_ANON=$anon" -e "TEST_SERVICE=$service" -e "TEST_RT_GUARDED=$guarded" --entrypoint python3 spark-scanner-local:v3 -B - < "$root/deploy/auth-policy/realtime_session_probe.py"
;
 END IF;
 IF to_regprocedure('auth.uid()') IS NULL THEN
   EXECUTE 'CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL STABLE AS $f$ SELECT NULLIF(auth.jwt()->>''sub'','''')::uuid $f
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,full_name text,account_status text,is_active boolean,profile_completion_status text,registration_source text,auth_epoch bigint DEFAULT 0,is_admin boolean DEFAULT false,is_security_admin boolean DEFAULT false);
CREATE TABLE public.session_security_state(session_id uuid PRIMARY KEY,user_id uuid,auth_epoch bigint,idle_expiry_at timestamptz,absolute_expiry_at timestamptz,revoked_at timestamptz,revoke_reason text);
CREATE TABLE public.security_audit_events(actor_user_id uuid,target_user_id uuid,event_type text,event_category text,severity text,result text,metadata jsonb);
CREATE TABLE public.session_probe(id int PRIMARY KEY);
INSERT INTO public.session_probe VALUES(1);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_security_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_probe ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.session_probe TO authenticated;
GRANT INSERT,SELECT ON public.session_probe TO service_role;
CREATE PUBLICATION supabase_realtime FOR TABLE public.session_probe;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE SQL STABLE AS $f$ SELECT auth.jwt()->>'role' $f$;
GRANT ALL ON public.profiles TO service_role;
CREATE POLICY probe_read ON public.session_probe TO authenticated USING(true);

CREATE OR REPLACE FUNCTION public.revoke_all_sessions(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int;
BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='all_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL;
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_all_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_all_sessions(uuid) TO service_role;
CREATE FUNCTION public.revoke_session_security_state(p_session_id uuid,p_user_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated int; BEGIN
 IF p_session_id IS NULL OR p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason=COALESCE(p_reason,'user_revoke') WHERE session_id=p_session_id AND user_id=p_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','NOT_FOUND'); END IF;
 RETURN jsonb_build_object('ok',true);
END;
$function$;
CREATE FUNCTION public.revoke_other_sessions(p_user_id uuid,p_keep_session_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int; BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='other_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL AND (p_keep_session_id IS NULL OR session_id <> p_keep_session_id);
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
CREATE FUNCTION public.admin_revoke_user_session(p_admin_user_id uuid,p_target_user_id uuid,p_session_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated integer;
BEGIN
 IF p_admin_user_id IS NULL OR p_target_user_id IS NULL OR p_session_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_admin_user_id AND is_security_admin IS TRUE AND is_active IS TRUE AND account_status = 'ACTIVE') THEN RETURN jsonb_build_object('ok',false,'error','ADMIN_ROLE_REQUIRED'); END IF;
 UPDATE public.session_security_state SET revoked_at = now(), revoke_reason = COALESCE(p_reason,'admin_revoke') WHERE session_id = p_session_id AND user_id = p_target_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','SESSION_NOT_FOUND_OR_ALREADY_REVOKED'); END IF;
 INSERT INTO public.security_audit_events(actor_user_id,target_user_id,event_type,event_category,severity,result,metadata)
 VALUES(p_admin_user_id,p_target_user_id,'admin_session_revoke','session','warning','success',jsonb_build_object('session_id',p_session_id,'reason',p_reason));
 RETURN jsonb_build_object('ok',true);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) TO service_role;
SQL
docker exec "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 -c "ALTER ROLE authenticator PASSWORD '$pw'; ALTER ROLE supabase_storage_admin PASSWORD '$pw';" >/dev/null
# Create actual storage runtime before applying restrictive RLS, not dummy tables.
mint() {
  docker run --rm --network "$net" -e "TEST_JWT_SECRET=$jwt" -e "TEST_ROLE=$1" --entrypoint python3 spark-scanner-local:v3 -B -c 'import json,base64,hmac,hashlib,time,os
def enc(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
a=enc(json.dumps({"alg":"HS256","typ":"JWT"}).encode())+b"."+enc(json.dumps({"role":os.environ["TEST_ROLE"],"aud":"authenticated","exp":int(time.time())+1800}).encode())
print((a+b"."+enc(hmac.new(os.environ["TEST_JWT_SECRET"].encode(),a,hashlib.sha256).digest())).decode())'
}
anon="$(mint anon)"; service="$(mint service_role)"
docker run -d --name "$storage" --network "$net" --network-alias storage --memory 1g \
 -e "ANON_KEY=$anon" -e "SERVICE_KEY=$service" -e "AUTH_JWT_SECRET=$jwt" -e "PGRST_JWT_SECRET=$jwt" \
 -e "DATABASE_URL=postgres://supabase_storage_admin:$pw@db:5432/postgres" -e POSTGREST_URL=http://rest:3000 \
 -e STORAGE_PUBLIC_URL=http://storage:5000 -e FILE_SIZE_LIMIT=52428800 -e STORAGE_BACKEND=file \
 -e FILE_STORAGE_BACKEND_PATH=/tmp/spark-test-storage -e TENANT_ID=stub -e REGION=stub -e GLOBAL_S3_BUCKET=stub \
 -e IS_MULTITENANT=false -e ENABLE_IMAGE_TRANSFORMATION=false "$storageimg" >/dev/null
echo FIXTURE_STORAGE_WAIT
wait_storage() {
 docker run --rm --network "$net" --entrypoint python3 spark-scanner-local:v3 -B -c 'import urllib.request,time
for i in range(90):
 try:
  if urllib.request.urlopen("http://storage:5000/status",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Fixture Storage startup failed")'
}
wait_storage
docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('storage.objects') is not null and to_regclass('storage.buckets') is not null" | grep -qx t
# Stop ONLY the disposable Storage container after native migrations complete.
# This prevents its background migration/queue transactions from holding ShareLocks
# while the fixture adds policies and session guards.
docker stop -t 15 "$storage" >/dev/null
echo FIXTURE_STORAGE_POLICY
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated,service_role;
GRANT SELECT ON storage.objects,storage.buckets TO authenticated;
GRANT ALL ON storage.objects,storage.buckets TO service_role;
CREATE POLICY probe_storage_read ON storage.objects TO authenticated USING(true);
CREATE POLICY probe_buckets_read ON storage.buckets TO authenticated USING(true);
COMMIT;
SQL
echo FIXTURE_SESSION_MIGRATIONS
for m in 20261225080000_asvs_live_session_guard 20261225080001_asvs_revoke_native_sessions 20261225080002_asvs_targeted_native_revoke; do
  docker exec -i "$pg" psql -U "$db_admin" --single-transaction -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/$m.sql" >/dev/null
done
# Native tables and targeted revocation checks with synthetic data, rolled back.
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <"$root/tests/database/asvsTargetedNativeRevoke.sql" >/dev/null
echo TARGETED_NATIVE_SQL_PASS
# All grants/policies committed before any Storage request resumes.
docker start "$storage" >/dev/null
wait_storage
echo FIXTURE_STORAGE_READY
# Prove the actual PostgREST hook from the DB role setting, not a mock gateway.
echo FIXTURE_REST_START
docker run -d --name "$rest" --network "$net" --network-alias rest --memory 512m \
  -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" \
  "$restimg" >/dev/null
# Native v2.174.6 assumes standard Supabase roles and schemas (upstream
# dev/postgres/zb-supabase-schema.sql and tenant_schema/realtime/schema.sql).
# Create these ONLY inside the disposable plain PostgreSQL fixture before
# starting Realtime. Use its expected supabase_admin migration owner.
echo FIXTURE_REALTIME_BOOTSTRAP
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE supabase_admin LOGIN SUPERUSER PASSWORD '$pw';
CREATE ROLE supabase_realtime_admin NOINHERIT NOLOGIN NOREPLICATION;
-- Required by upstream 20261029120000_revoke_schema_migrations_grants.ex. The
-- fixture does not need a dashboard login or any dashboard-user grants itself.
CREATE ROLE dashboard_user NOLOGIN;
CREATE SCHEMA realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA _realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA extensions AUTHORIZATION supabase_admin;
GRANT anon,authenticated,service_role TO supabase_realtime_admin;
GRANT CREATE ON DATABASE postgres TO supabase_realtime_admin;
ALTER ROLE supabase_realtime_admin SET search_path=public,extensions,realtime;
GRANT SET ON PARAMETER log_min_messages TO supabase_realtime_admin;
GRANT CREATE,USAGE ON SCHEMA public TO supabase_realtime_admin;
GRANT USAGE ON SCHEMA extensions,auth TO supabase_realtime_admin;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO supabase_realtime_admin;
GRANT USAGE ON SCHEMA realtime TO postgres,anon,authenticated,service_role;
GRANT ALL ON SCHEMA realtime TO supabase_realtime_admin;
GRANT CREATE,USAGE ON SCHEMA _realtime TO supabase_realtime_admin;
SQL
# Start actual pinned Realtime on an isolated local tenant and a logical replication database.
echo FIXTURE_REALTIME_START
docker run -d --name "$rt" --network "$net" --network-alias realtime-dev.supabase-realtime --memory 1g \
 -e PORT=4000 -e DB_HOST=db -e DB_PORT=5432 -e DB_USER=supabase_admin -e "DB_PASSWORD=$pw" -e DB_NAME=postgres -e DB_IP_VERSION=ipv4 \
 -e 'DB_AFTER_CONNECT_QUERY=SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime -e "DB_ENC_KEY_GCM=$(openssl rand -hex 16)" \
 -e "API_JWT_SECRET=$jwt" -e "METRICS_JWT_SECRET=$jwt" -e "SECRET_KEY_BASE=$(openssl rand -hex 64)" \
 -e ERL_AFLAGS='-proto_dist inet_tcp' -e APP_NAME=realtime -e REGION=us-east-1 -e SEED_SELF_HOST=true -e SELF_HOST_TENANT_NAME=realtime-dev -e SELF_HOST_TENANT_DB_HOST=db -e SELF_HOST_TENANT_DB_PORT=5432 -e RUN_JANITOR=true \
 -e CLUSTER_STRATEGIES='' -e GEN_RPC_SOCKET_IP=127.0.0.1 -e RLIMIT_NOFILE=10000 \
 "$rtimg" >/dev/null
# Health requests activate tenant migrations; no external host ports or data.
docker run --rm -i --network "$net" -e "TEST_SERVICE=$service" --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import os,time,urllib.request,urllib.error
url="http://realtime-dev.supabase-realtime:4000/api/tenants/realtime-dev/health"
last="unknown"
for i in range(90):
    try:
        if urllib.request.urlopen(urllib.request.Request(url,headers={"Authorization":"Bearer "+os.environ["TEST_SERVICE"]}),timeout=3).status==200: break
    except urllib.error.HTTPError as error: last="HTTP "+str(error.code);time.sleep(2)
    except Exception as error: last=type(error).__name__;time.sleep(2)
else: raise SystemExit("Realtime tenant startup failed: "+last)
PY
for i in $(seq 1 60); do
  if docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('realtime.messages') is not null" | grep -qx t; then break; fi
  sleep 2
done
docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('realtime.messages') is not null" | grep -qx t
docker stop -t 15 "$rt" >/dev/null
echo FIXTURE_REALTIME_POLICY
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
-- Model a permissive topic policy constrained by the exact production live-session helper.
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA realtime TO authenticated;
GRANT SELECT,INSERT ON realtime.messages TO authenticated;
CREATE POLICY isolated_rt_probe_read ON realtime.messages FOR SELECT TO authenticated USING (public.spark_session_is_live_v1());
CREATE POLICY isolated_rt_probe_write ON realtime.messages FOR INSERT TO authenticated WITH CHECK (public.spark_session_is_live_v1());
COMMIT;
SQL
docker start "$rt" >/dev/null
# A successful first startup does not establish readiness after restart.
docker run --rm -i --network "$net" -e "TEST_SERVICE=$service" --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import os,time,urllib.request
for _ in range(90):
    try:
        req=urllib.request.Request('http://realtime-dev.supabase-realtime:4000/api/tenants/realtime-dev/health',headers={'Authorization':'Bearer '+os.environ['TEST_SERVICE']})
        if urllib.request.urlopen(req,timeout=3).status==200: break
    except Exception: time.sleep(2)
else: raise SystemExit('Realtime health after restart failed')
PY
echo FIXTURE_REALTIME_READY
guarded=0
if [[ -n "$denoimg" ]]; then
 docker image inspect "$denoimg" >/dev/null
 # This fixture represents only the production FULL RPC contract, not production user records.
 docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
 CREATE FUNCTION public.get_my_auth_access_state_v3() RETURNS jsonb
 LANGUAGE SQL STABLE AS $f$
 SELECT jsonb_build_object('has_session',true,'access_level','FULL','user_id',auth.uid(),'session_id',auth.jwt()->>'session_id')
 $f$;
 REVOKE ALL ON FUNCTION public.get_my_auth_access_state_v3() FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION public.get_my_auth_access_state_v3() TO authenticated;
SQL
 docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/20261225080003_asvs_realtime_authorize.sql"
 echo FIXTURE_GUARD_TYPECHECK
 docker run --rm --network "$net" -v "$root/deploy/realtime-guard:/guard:ro" --entrypoint deno "$denoimg" check --no-remote /guard/server.ts /guard/gate_test.ts
 echo FIXTURE_GUARD_UNIT_TESTS
 docker run --rm --network "$net" -v "$root/deploy/realtime-guard:/guard:ro" --entrypoint deno "$denoimg" test --no-remote /guard/gate_test.ts
 echo FIXTURE_GUARD_START
 docker run -d --name "$guard" --network "$net" --network-alias guard --memory 512m \
   -e "SPARK_RT_ANON_KEY=$anon" -e SPARK_RT_ORIGINS=http://fixture.invalid \
   -e SPARK_RT_AUTH_URL=http://rest:3000/rpc/spark_realtime_authorize_v1 \
   -e SPARK_RT_WEBSOCKET_UPSTREAM=http://realtime-dev.supabase-realtime:4000/socket/websocket \
   -e SPARK_RT_BROADCAST_UPSTREAM=http://realtime-dev.supabase-realtime:4000/api/broadcast \
   -e SPARK_RT_BIND_HOST=0.0.0.0 -v "$root/deploy/realtime-guard:/guard:ro" \
   --entrypoint deno "$denoimg" run --no-remote --allow-env --allow-net /guard/server.ts >/dev/null
 guarded=1
fi
docker run --rm -i --network "$net" -e "TEST_ANON=$anon" -e "TEST_SERVICE=$service" -e "TEST_RT_GUARDED=$guarded" --entrypoint python3 spark-scanner-local:v3 -B - < "$root/deploy/auth-policy/realtime_session_probe.py"
;
 END IF;
 IF to_regprocedure('auth.role()') IS NULL THEN
   EXECUTE 'CREATE FUNCTION auth.role() RETURNS text LANGUAGE SQL STABLE AS $f$ SELECT auth.jwt()->>''role'' $f
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,full_name text,account_status text,is_active boolean,profile_completion_status text,registration_source text,auth_epoch bigint DEFAULT 0,is_admin boolean DEFAULT false,is_security_admin boolean DEFAULT false);
CREATE TABLE public.session_security_state(session_id uuid PRIMARY KEY,user_id uuid,auth_epoch bigint,idle_expiry_at timestamptz,absolute_expiry_at timestamptz,revoked_at timestamptz,revoke_reason text);
CREATE TABLE public.security_audit_events(actor_user_id uuid,target_user_id uuid,event_type text,event_category text,severity text,result text,metadata jsonb);
CREATE TABLE public.session_probe(id int PRIMARY KEY);
INSERT INTO public.session_probe VALUES(1);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_security_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_probe ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.session_probe TO authenticated;
GRANT INSERT,SELECT ON public.session_probe TO service_role;
CREATE PUBLICATION supabase_realtime FOR TABLE public.session_probe;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE SQL STABLE AS $f$ SELECT auth.jwt()->>'role' $f$;
GRANT ALL ON public.profiles TO service_role;
CREATE POLICY probe_read ON public.session_probe TO authenticated USING(true);

CREATE OR REPLACE FUNCTION public.revoke_all_sessions(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int;
BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='all_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL;
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_all_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_all_sessions(uuid) TO service_role;
CREATE FUNCTION public.revoke_session_security_state(p_session_id uuid,p_user_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated int; BEGIN
 IF p_session_id IS NULL OR p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason=COALESCE(p_reason,'user_revoke') WHERE session_id=p_session_id AND user_id=p_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','NOT_FOUND'); END IF;
 RETURN jsonb_build_object('ok',true);
END;
$function$;
CREATE FUNCTION public.revoke_other_sessions(p_user_id uuid,p_keep_session_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int; BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='other_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL AND (p_keep_session_id IS NULL OR session_id <> p_keep_session_id);
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
CREATE FUNCTION public.admin_revoke_user_session(p_admin_user_id uuid,p_target_user_id uuid,p_session_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated integer;
BEGIN
 IF p_admin_user_id IS NULL OR p_target_user_id IS NULL OR p_session_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_admin_user_id AND is_security_admin IS TRUE AND is_active IS TRUE AND account_status = 'ACTIVE') THEN RETURN jsonb_build_object('ok',false,'error','ADMIN_ROLE_REQUIRED'); END IF;
 UPDATE public.session_security_state SET revoked_at = now(), revoke_reason = COALESCE(p_reason,'admin_revoke') WHERE session_id = p_session_id AND user_id = p_target_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','SESSION_NOT_FOUND_OR_ALREADY_REVOKED'); END IF;
 INSERT INTO public.security_audit_events(actor_user_id,target_user_id,event_type,event_category,severity,result,metadata)
 VALUES(p_admin_user_id,p_target_user_id,'admin_session_revoke','session','warning','success',jsonb_build_object('session_id',p_session_id,'reason',p_reason));
 RETURN jsonb_build_object('ok',true);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) TO service_role;
SQL
docker exec "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 -c "ALTER ROLE authenticator PASSWORD '$pw'; ALTER ROLE supabase_storage_admin PASSWORD '$pw';" >/dev/null
# Create actual storage runtime before applying restrictive RLS, not dummy tables.
mint() {
  docker run --rm --network "$net" -e "TEST_JWT_SECRET=$jwt" -e "TEST_ROLE=$1" --entrypoint python3 spark-scanner-local:v3 -B -c 'import json,base64,hmac,hashlib,time,os
def enc(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
a=enc(json.dumps({"alg":"HS256","typ":"JWT"}).encode())+b"."+enc(json.dumps({"role":os.environ["TEST_ROLE"],"aud":"authenticated","exp":int(time.time())+1800}).encode())
print((a+b"."+enc(hmac.new(os.environ["TEST_JWT_SECRET"].encode(),a,hashlib.sha256).digest())).decode())'
}
anon="$(mint anon)"; service="$(mint service_role)"
docker run -d --name "$storage" --network "$net" --network-alias storage --memory 1g \
 -e "ANON_KEY=$anon" -e "SERVICE_KEY=$service" -e "AUTH_JWT_SECRET=$jwt" -e "PGRST_JWT_SECRET=$jwt" \
 -e "DATABASE_URL=postgres://supabase_storage_admin:$pw@db:5432/postgres" -e POSTGREST_URL=http://rest:3000 \
 -e STORAGE_PUBLIC_URL=http://storage:5000 -e FILE_SIZE_LIMIT=52428800 -e STORAGE_BACKEND=file \
 -e FILE_STORAGE_BACKEND_PATH=/tmp/spark-test-storage -e TENANT_ID=stub -e REGION=stub -e GLOBAL_S3_BUCKET=stub \
 -e IS_MULTITENANT=false -e ENABLE_IMAGE_TRANSFORMATION=false "$storageimg" >/dev/null
echo FIXTURE_STORAGE_WAIT
wait_storage() {
 docker run --rm --network "$net" --entrypoint python3 spark-scanner-local:v3 -B -c 'import urllib.request,time
for i in range(90):
 try:
  if urllib.request.urlopen("http://storage:5000/status",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Fixture Storage startup failed")'
}
wait_storage
docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('storage.objects') is not null and to_regclass('storage.buckets') is not null" | grep -qx t
# Stop ONLY the disposable Storage container after native migrations complete.
# This prevents its background migration/queue transactions from holding ShareLocks
# while the fixture adds policies and session guards.
docker stop -t 15 "$storage" >/dev/null
echo FIXTURE_STORAGE_POLICY
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated,service_role;
GRANT SELECT ON storage.objects,storage.buckets TO authenticated;
GRANT ALL ON storage.objects,storage.buckets TO service_role;
CREATE POLICY probe_storage_read ON storage.objects TO authenticated USING(true);
CREATE POLICY probe_buckets_read ON storage.buckets TO authenticated USING(true);
COMMIT;
SQL
echo FIXTURE_SESSION_MIGRATIONS
for m in 20261225080000_asvs_live_session_guard 20261225080001_asvs_revoke_native_sessions 20261225080002_asvs_targeted_native_revoke; do
  docker exec -i "$pg" psql -U "$db_admin" --single-transaction -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/$m.sql" >/dev/null
done
# Native tables and targeted revocation checks with synthetic data, rolled back.
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <"$root/tests/database/asvsTargetedNativeRevoke.sql" >/dev/null
echo TARGETED_NATIVE_SQL_PASS
# All grants/policies committed before any Storage request resumes.
docker start "$storage" >/dev/null
wait_storage
echo FIXTURE_STORAGE_READY
# Prove the actual PostgREST hook from the DB role setting, not a mock gateway.
echo FIXTURE_REST_START
docker run -d --name "$rest" --network "$net" --network-alias rest --memory 512m \
  -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" \
  "$restimg" >/dev/null
# Native v2.174.6 assumes standard Supabase roles and schemas (upstream
# dev/postgres/zb-supabase-schema.sql and tenant_schema/realtime/schema.sql).
# Create these ONLY inside the disposable plain PostgreSQL fixture before
# starting Realtime. Use its expected supabase_admin migration owner.
echo FIXTURE_REALTIME_BOOTSTRAP
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE supabase_admin LOGIN SUPERUSER PASSWORD '$pw';
CREATE ROLE supabase_realtime_admin NOINHERIT NOLOGIN NOREPLICATION;
-- Required by upstream 20261029120000_revoke_schema_migrations_grants.ex. The
-- fixture does not need a dashboard login or any dashboard-user grants itself.
CREATE ROLE dashboard_user NOLOGIN;
CREATE SCHEMA realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA _realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA extensions AUTHORIZATION supabase_admin;
GRANT anon,authenticated,service_role TO supabase_realtime_admin;
GRANT CREATE ON DATABASE postgres TO supabase_realtime_admin;
ALTER ROLE supabase_realtime_admin SET search_path=public,extensions,realtime;
GRANT SET ON PARAMETER log_min_messages TO supabase_realtime_admin;
GRANT CREATE,USAGE ON SCHEMA public TO supabase_realtime_admin;
GRANT USAGE ON SCHEMA extensions,auth TO supabase_realtime_admin;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO supabase_realtime_admin;
GRANT USAGE ON SCHEMA realtime TO postgres,anon,authenticated,service_role;
GRANT ALL ON SCHEMA realtime TO supabase_realtime_admin;
GRANT CREATE,USAGE ON SCHEMA _realtime TO supabase_realtime_admin;
SQL
# Start actual pinned Realtime on an isolated local tenant and a logical replication database.
echo FIXTURE_REALTIME_START
docker run -d --name "$rt" --network "$net" --network-alias realtime-dev.supabase-realtime --memory 1g \
 -e PORT=4000 -e DB_HOST=db -e DB_PORT=5432 -e DB_USER=supabase_admin -e "DB_PASSWORD=$pw" -e DB_NAME=postgres -e DB_IP_VERSION=ipv4 \
 -e 'DB_AFTER_CONNECT_QUERY=SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime -e "DB_ENC_KEY_GCM=$(openssl rand -hex 16)" \
 -e "API_JWT_SECRET=$jwt" -e "METRICS_JWT_SECRET=$jwt" -e "SECRET_KEY_BASE=$(openssl rand -hex 64)" \
 -e ERL_AFLAGS='-proto_dist inet_tcp' -e APP_NAME=realtime -e REGION=us-east-1 -e SEED_SELF_HOST=true -e SELF_HOST_TENANT_NAME=realtime-dev -e SELF_HOST_TENANT_DB_HOST=db -e SELF_HOST_TENANT_DB_PORT=5432 -e RUN_JANITOR=true \
 -e CLUSTER_STRATEGIES='' -e GEN_RPC_SOCKET_IP=127.0.0.1 -e RLIMIT_NOFILE=10000 \
 "$rtimg" >/dev/null
# Health requests activate tenant migrations; no external host ports or data.
docker run --rm -i --network "$net" -e "TEST_SERVICE=$service" --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import os,time,urllib.request,urllib.error
url="http://realtime-dev.supabase-realtime:4000/api/tenants/realtime-dev/health"
last="unknown"
for i in range(90):
    try:
        if urllib.request.urlopen(urllib.request.Request(url,headers={"Authorization":"Bearer "+os.environ["TEST_SERVICE"]}),timeout=3).status==200: break
    except urllib.error.HTTPError as error: last="HTTP "+str(error.code);time.sleep(2)
    except Exception as error: last=type(error).__name__;time.sleep(2)
else: raise SystemExit("Realtime tenant startup failed: "+last)
PY
for i in $(seq 1 60); do
  if docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('realtime.messages') is not null" | grep -qx t; then break; fi
  sleep 2
done
docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('realtime.messages') is not null" | grep -qx t
docker stop -t 15 "$rt" >/dev/null
echo FIXTURE_REALTIME_POLICY
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
-- Model a permissive topic policy constrained by the exact production live-session helper.
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA realtime TO authenticated;
GRANT SELECT,INSERT ON realtime.messages TO authenticated;
CREATE POLICY isolated_rt_probe_read ON realtime.messages FOR SELECT TO authenticated USING (public.spark_session_is_live_v1());
CREATE POLICY isolated_rt_probe_write ON realtime.messages FOR INSERT TO authenticated WITH CHECK (public.spark_session_is_live_v1());
COMMIT;
SQL
docker start "$rt" >/dev/null
# A successful first startup does not establish readiness after restart.
docker run --rm -i --network "$net" -e "TEST_SERVICE=$service" --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import os,time,urllib.request
for _ in range(90):
    try:
        req=urllib.request.Request('http://realtime-dev.supabase-realtime:4000/api/tenants/realtime-dev/health',headers={'Authorization':'Bearer '+os.environ['TEST_SERVICE']})
        if urllib.request.urlopen(req,timeout=3).status==200: break
    except Exception: time.sleep(2)
else: raise SystemExit('Realtime health after restart failed')
PY
echo FIXTURE_REALTIME_READY
guarded=0
if [[ -n "$denoimg" ]]; then
 docker image inspect "$denoimg" >/dev/null
 # This fixture represents only the production FULL RPC contract, not production user records.
 docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
 CREATE FUNCTION public.get_my_auth_access_state_v3() RETURNS jsonb
 LANGUAGE SQL STABLE AS $f$
 SELECT jsonb_build_object('has_session',true,'access_level','FULL','user_id',auth.uid(),'session_id',auth.jwt()->>'session_id')
 $f$;
 REVOKE ALL ON FUNCTION public.get_my_auth_access_state_v3() FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION public.get_my_auth_access_state_v3() TO authenticated;
SQL
 docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/20261225080003_asvs_realtime_authorize.sql"
 echo FIXTURE_GUARD_TYPECHECK
 docker run --rm --network "$net" -v "$root/deploy/realtime-guard:/guard:ro" --entrypoint deno "$denoimg" check --no-remote /guard/server.ts /guard/gate_test.ts
 echo FIXTURE_GUARD_UNIT_TESTS
 docker run --rm --network "$net" -v "$root/deploy/realtime-guard:/guard:ro" --entrypoint deno "$denoimg" test --no-remote /guard/gate_test.ts
 echo FIXTURE_GUARD_START
 docker run -d --name "$guard" --network "$net" --network-alias guard --memory 512m \
   -e "SPARK_RT_ANON_KEY=$anon" -e SPARK_RT_ORIGINS=http://fixture.invalid \
   -e SPARK_RT_AUTH_URL=http://rest:3000/rpc/spark_realtime_authorize_v1 \
   -e SPARK_RT_WEBSOCKET_UPSTREAM=http://realtime-dev.supabase-realtime:4000/socket/websocket \
   -e SPARK_RT_BROADCAST_UPSTREAM=http://realtime-dev.supabase-realtime:4000/api/broadcast \
   -e SPARK_RT_BIND_HOST=0.0.0.0 -v "$root/deploy/realtime-guard:/guard:ro" \
   --entrypoint deno "$denoimg" run --no-remote --allow-env --allow-net /guard/server.ts >/dev/null
 guarded=1
fi
docker run --rm -i --network "$net" -e "TEST_ANON=$anon" -e "TEST_SERVICE=$service" -e "TEST_RT_GUARDED=$guarded" --entrypoint python3 spark-scanner-local:v3 -B - < "$root/deploy/auth-policy/realtime_session_probe.py"
;
 END IF;
END $block$;
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,full_name text,account_status text,is_active boolean,profile_completion_status text,registration_source text,auth_epoch bigint DEFAULT 0,is_admin boolean DEFAULT false,is_security_admin boolean DEFAULT false);
CREATE TABLE public.session_security_state(session_id uuid PRIMARY KEY,user_id uuid,auth_epoch bigint,idle_expiry_at timestamptz,absolute_expiry_at timestamptz,revoked_at timestamptz,revoke_reason text);
CREATE TABLE public.security_audit_events(actor_user_id uuid,target_user_id uuid,event_type text,event_category text,severity text,result text,metadata jsonb);
CREATE TABLE public.session_probe(id int PRIMARY KEY);
INSERT INTO public.session_probe VALUES(1);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_security_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_probe ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.session_probe TO authenticated;
GRANT INSERT,SELECT ON public.session_probe TO service_role;
CREATE PUBLICATION supabase_realtime FOR TABLE public.session_probe;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE SQL STABLE AS $f$ SELECT auth.jwt()->>'role' $f$;
GRANT ALL ON public.profiles TO service_role;
CREATE POLICY probe_read ON public.session_probe TO authenticated USING(true);

CREATE OR REPLACE FUNCTION public.revoke_all_sessions(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int;
BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='all_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL;
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_all_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_all_sessions(uuid) TO service_role;
CREATE FUNCTION public.revoke_session_security_state(p_session_id uuid,p_user_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated int; BEGIN
 IF p_session_id IS NULL OR p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason=COALESCE(p_reason,'user_revoke') WHERE session_id=p_session_id AND user_id=p_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','NOT_FOUND'); END IF;
 RETURN jsonb_build_object('ok',true);
END;
$function$;
CREATE FUNCTION public.revoke_other_sessions(p_user_id uuid,p_keep_session_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int; BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='other_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL AND (p_keep_session_id IS NULL OR session_id <> p_keep_session_id);
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
CREATE FUNCTION public.admin_revoke_user_session(p_admin_user_id uuid,p_target_user_id uuid,p_session_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated integer;
BEGIN
 IF p_admin_user_id IS NULL OR p_target_user_id IS NULL OR p_session_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_admin_user_id AND is_security_admin IS TRUE AND is_active IS TRUE AND account_status = 'ACTIVE') THEN RETURN jsonb_build_object('ok',false,'error','ADMIN_ROLE_REQUIRED'); END IF;
 UPDATE public.session_security_state SET revoked_at = now(), revoke_reason = COALESCE(p_reason,'admin_revoke') WHERE session_id = p_session_id AND user_id = p_target_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','SESSION_NOT_FOUND_OR_ALREADY_REVOKED'); END IF;
 INSERT INTO public.security_audit_events(actor_user_id,target_user_id,event_type,event_category,severity,result,metadata)
 VALUES(p_admin_user_id,p_target_user_id,'admin_session_revoke','session','warning','success',jsonb_build_object('session_id',p_session_id,'reason',p_reason));
 RETURN jsonb_build_object('ok',true);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) TO service_role;
SQL
docker exec "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 -c "ALTER ROLE authenticator PASSWORD '$pw'; ALTER ROLE supabase_storage_admin PASSWORD '$pw';" >/dev/null
# Create actual storage runtime before applying restrictive RLS, not dummy tables.
mint() {
  docker run --rm --network "$net" -e "TEST_JWT_SECRET=$jwt" -e "TEST_ROLE=$1" --entrypoint python3 spark-scanner-local:v3 -B -c 'import json,base64,hmac,hashlib,time,os
def enc(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
a=enc(json.dumps({"alg":"HS256","typ":"JWT"}).encode())+b"."+enc(json.dumps({"role":os.environ["TEST_ROLE"],"aud":"authenticated","exp":int(time.time())+1800}).encode())
print((a+b"."+enc(hmac.new(os.environ["TEST_JWT_SECRET"].encode(),a,hashlib.sha256).digest())).decode())'
}
anon="$(mint anon)"; service="$(mint service_role)"
docker run -d --name "$storage" --network "$net" --network-alias storage --memory 1g \
 -e "ANON_KEY=$anon" -e "SERVICE_KEY=$service" -e "AUTH_JWT_SECRET=$jwt" -e "PGRST_JWT_SECRET=$jwt" \
 -e "DATABASE_URL=postgres://supabase_storage_admin:$pw@db:5432/postgres" -e POSTGREST_URL=http://rest:3000 \
 -e STORAGE_PUBLIC_URL=http://storage:5000 -e FILE_SIZE_LIMIT=52428800 -e STORAGE_BACKEND=file \
 -e FILE_STORAGE_BACKEND_PATH=/tmp/spark-test-storage -e TENANT_ID=stub -e REGION=stub -e GLOBAL_S3_BUCKET=stub \
 -e IS_MULTITENANT=false -e ENABLE_IMAGE_TRANSFORMATION=false "$storageimg" >/dev/null
echo FIXTURE_STORAGE_WAIT
wait_storage() {
 docker run --rm --network "$net" --entrypoint python3 spark-scanner-local:v3 -B -c 'import urllib.request,time
for i in range(90):
 try:
  if urllib.request.urlopen("http://storage:5000/status",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Fixture Storage startup failed")'
}
wait_storage
docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('storage.objects') is not null and to_regclass('storage.buckets') is not null" | grep -qx t
# Stop ONLY the disposable Storage container after native migrations complete.
# This prevents its background migration/queue transactions from holding ShareLocks
# while the fixture adds policies and session guards.
docker stop -t 15 "$storage" >/dev/null
echo FIXTURE_STORAGE_POLICY
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated,service_role;
GRANT SELECT ON storage.objects,storage.buckets TO authenticated;
GRANT ALL ON storage.objects,storage.buckets TO service_role;
CREATE POLICY probe_storage_read ON storage.objects TO authenticated USING(true);
CREATE POLICY probe_buckets_read ON storage.buckets TO authenticated USING(true);
COMMIT;
SQL
echo FIXTURE_SESSION_MIGRATIONS
for m in 20261225080000_asvs_live_session_guard 20261225080001_asvs_revoke_native_sessions 20261225080002_asvs_targeted_native_revoke; do
  docker exec -i "$pg" psql -U "$db_admin" --single-transaction -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/$m.sql" >/dev/null
done
# Native tables and targeted revocation checks with synthetic data, rolled back.
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <"$root/tests/database/asvsTargetedNativeRevoke.sql" >/dev/null
echo TARGETED_NATIVE_SQL_PASS
# All grants/policies committed before any Storage request resumes.
docker start "$storage" >/dev/null
wait_storage
echo FIXTURE_STORAGE_READY
# Prove the actual PostgREST hook from the DB role setting, not a mock gateway.
echo FIXTURE_REST_START
docker run -d --name "$rest" --network "$net" --network-alias rest --memory 512m \
  -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" \
  "$restimg" >/dev/null
# Native v2.174.6 assumes standard Supabase roles and schemas (upstream
# dev/postgres/zb-supabase-schema.sql and tenant_schema/realtime/schema.sql).
# Create these ONLY inside the disposable plain PostgreSQL fixture before
# starting Realtime. Use its expected supabase_admin migration owner.
echo FIXTURE_REALTIME_BOOTSTRAP
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE supabase_admin LOGIN SUPERUSER PASSWORD '$pw';
CREATE ROLE supabase_realtime_admin NOINHERIT NOLOGIN NOREPLICATION;
-- Required by upstream 20261029120000_revoke_schema_migrations_grants.ex. The
-- fixture does not need a dashboard login or any dashboard-user grants itself.
CREATE ROLE dashboard_user NOLOGIN;
CREATE SCHEMA realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA _realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA extensions AUTHORIZATION supabase_admin;
GRANT anon,authenticated,service_role TO supabase_realtime_admin;
GRANT CREATE ON DATABASE postgres TO supabase_realtime_admin;
ALTER ROLE supabase_realtime_admin SET search_path=public,extensions,realtime;
GRANT SET ON PARAMETER log_min_messages TO supabase_realtime_admin;
GRANT CREATE,USAGE ON SCHEMA public TO supabase_realtime_admin;
GRANT USAGE ON SCHEMA extensions,auth TO supabase_realtime_admin;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO supabase_realtime_admin;
GRANT USAGE ON SCHEMA realtime TO postgres,anon,authenticated,service_role;
GRANT ALL ON SCHEMA realtime TO supabase_realtime_admin;
GRANT CREATE,USAGE ON SCHEMA _realtime TO supabase_realtime_admin;
SQL
# Start actual pinned Realtime on an isolated local tenant and a logical replication database.
echo FIXTURE_REALTIME_START
docker run -d --name "$rt" --network "$net" --network-alias realtime-dev.supabase-realtime --memory 1g \
 -e PORT=4000 -e DB_HOST=db -e DB_PORT=5432 -e DB_USER=supabase_admin -e "DB_PASSWORD=$pw" -e DB_NAME=postgres -e DB_IP_VERSION=ipv4 \
 -e 'DB_AFTER_CONNECT_QUERY=SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime -e "DB_ENC_KEY_GCM=$(openssl rand -hex 16)" \
 -e "API_JWT_SECRET=$jwt" -e "METRICS_JWT_SECRET=$jwt" -e "SECRET_KEY_BASE=$(openssl rand -hex 64)" \
 -e ERL_AFLAGS='-proto_dist inet_tcp' -e APP_NAME=realtime -e REGION=us-east-1 -e SEED_SELF_HOST=true -e SELF_HOST_TENANT_NAME=realtime-dev -e SELF_HOST_TENANT_DB_HOST=db -e SELF_HOST_TENANT_DB_PORT=5432 -e RUN_JANITOR=true \
 -e CLUSTER_STRATEGIES='' -e GEN_RPC_SOCKET_IP=127.0.0.1 -e RLIMIT_NOFILE=10000 \
 "$rtimg" >/dev/null
# Health requests activate tenant migrations; no external host ports or data.
docker run --rm -i --network "$net" -e "TEST_SERVICE=$service" --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import os,time,urllib.request,urllib.error
url="http://realtime-dev.supabase-realtime:4000/api/tenants/realtime-dev/health"
last="unknown"
for i in range(90):
    try:
        if urllib.request.urlopen(urllib.request.Request(url,headers={"Authorization":"Bearer "+os.environ["TEST_SERVICE"]}),timeout=3).status==200: break
    except urllib.error.HTTPError as error: last="HTTP "+str(error.code);time.sleep(2)
    except Exception as error: last=type(error).__name__;time.sleep(2)
else: raise SystemExit("Realtime tenant startup failed: "+last)
PY
for i in $(seq 1 60); do
  if docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('realtime.messages') is not null" | grep -qx t; then break; fi
  sleep 2
done
docker exec "$pg" psql -U "$db_admin" -Atc "select to_regclass('realtime.messages') is not null" | grep -qx t
docker stop -t 15 "$rt" >/dev/null
echo FIXTURE_REALTIME_POLICY
docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
-- Model a permissive topic policy constrained by the exact production live-session helper.
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA realtime TO authenticated;
GRANT SELECT,INSERT ON realtime.messages TO authenticated;
CREATE POLICY isolated_rt_probe_read ON realtime.messages FOR SELECT TO authenticated USING (public.spark_session_is_live_v1());
CREATE POLICY isolated_rt_probe_write ON realtime.messages FOR INSERT TO authenticated WITH CHECK (public.spark_session_is_live_v1());
COMMIT;
SQL
docker start "$rt" >/dev/null
# A successful first startup does not establish readiness after restart.
docker run --rm -i --network "$net" -e "TEST_SERVICE=$service" --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import os,time,urllib.request
for _ in range(90):
    try:
        req=urllib.request.Request('http://realtime-dev.supabase-realtime:4000/api/tenants/realtime-dev/health',headers={'Authorization':'Bearer '+os.environ['TEST_SERVICE']})
        if urllib.request.urlopen(req,timeout=3).status==200: break
    except Exception: time.sleep(2)
else: raise SystemExit('Realtime health after restart failed')
PY
echo FIXTURE_REALTIME_READY
guarded=0
if [[ -n "$denoimg" ]]; then
 docker image inspect "$denoimg" >/dev/null
 # This fixture represents only the production FULL RPC contract, not production user records.
 docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 <<'SQL'
 CREATE FUNCTION public.get_my_auth_access_state_v3() RETURNS jsonb
 LANGUAGE SQL STABLE AS $f$
 SELECT jsonb_build_object('has_session',true,'access_level','FULL','user_id',auth.uid(),'session_id',auth.jwt()->>'session_id')
 $f$;
 REVOKE ALL ON FUNCTION public.get_my_auth_access_state_v3() FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION public.get_my_auth_access_state_v3() TO authenticated;
SQL
 docker exec -i "$pg" psql -U "$db_admin" -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/20261225080003_asvs_realtime_authorize.sql"
 echo FIXTURE_GUARD_TYPECHECK
 docker run --rm --network "$net" -v "$root/deploy/realtime-guard:/guard:ro" --entrypoint deno "$denoimg" check --no-remote /guard/server.ts /guard/gate_test.ts
 echo FIXTURE_GUARD_UNIT_TESTS
 docker run --rm --network "$net" -v "$root/deploy/realtime-guard:/guard:ro" --entrypoint deno "$denoimg" test --no-remote /guard/gate_test.ts
 echo FIXTURE_GUARD_START
 docker run -d --name "$guard" --network "$net" --network-alias guard --memory 512m \
   -e "SPARK_RT_ANON_KEY=$anon" -e SPARK_RT_ORIGINS=http://fixture.invalid \
   -e SPARK_RT_AUTH_URL=http://rest:3000/rpc/spark_realtime_authorize_v1 \
   -e SPARK_RT_WEBSOCKET_UPSTREAM=http://realtime-dev.supabase-realtime:4000/socket/websocket \
   -e SPARK_RT_BROADCAST_UPSTREAM=http://realtime-dev.supabase-realtime:4000/api/broadcast \
   -e SPARK_RT_BIND_HOST=0.0.0.0 -v "$root/deploy/realtime-guard:/guard:ro" \
   --entrypoint deno "$denoimg" run --no-remote --allow-env --allow-net /guard/server.ts >/dev/null
 guarded=1
fi
docker run --rm -i --network "$net" -e "TEST_ANON=$anon" -e "TEST_SERVICE=$service" -e "TEST_RT_GUARDED=$guarded" --entrypoint python3 spark-scanner-local:v3 -B - < "$root/deploy/auth-policy/realtime_session_probe.py"
