#!/usr/bin/env bash
# Disposable, actual Supabase runtime. No production service/volume/credential reuse.
set -euo pipefail
[[ $# == 11 || $# == 12 ]] || { echo "Usage: $0 DB_IMAGE AUTH_IMAGE REST_IMAGE STORAGE_IMAGE EDGE_IMAGE REALTIME_IMAGE PYTHON_IMAGE SCHEMA_DIR FUNCTIONS_DIR DENO_CACHE_DIR SEED_SQL [DISPOSABLE_PRE_FIXTURE_SQL]"; exit 64; }
dbimg="$1"; authimg="$2"; restimg="$3"; storageimg="$4"; edgeimg="$5"; rtimg="$6"; pyimg="$7"
schema="$(realpath -e "$8")"; source="$(realpath -e "$9")"; cache="$(realpath -e "${10}")"; seed="$(realpath -e "${11}")"
pre_sql=""; if [[ $# == 12 ]]; then pre_sql="$(realpath -e "${12}")"; [[ -f "$pre_sql" ]] || exit 65; fi
oldstorage=supabase/storage-api:v1.98.6
oldrt=supabase/realtime:v2.174.6
for img in "$dbimg" "$authimg" "$restimg" "$storageimg" "$edgeimg" "$rtimg" "$pyimg" "$oldstorage" "$oldrt"; do docker image inspect "$img" >/dev/null; done
[[ -d "$schema" && -d "$source/main" && -d "$source/minutes-attachment-upload" && -d "$cache" && -f "$seed" && -f "$schema/app-schema.dump" && -f "$schema/native-policies.sql" && -f "$schema/extensions.sql" && "$(stat -c %a "$schema")" == 700 ]] || exit 65
# No accidental use of production cache/edge writable bind mounts. Copy reviewed source/cache to disposable staging.
umask 077
suffix="$(openssl rand -hex 6)"; net="spark-asvs-attachment-$suffix"; work="$(mktemp -d "/tmp/$net.XXXXXX")"
pg="$net-db"; auth="$net-auth"; rest="$net-rest"; storage="$net-storage"; edge="$net-edge"; gateway="$net-gateway"; realtime="$net-realtime"
stage=prepare
mark(){ stage="$1"; printf 'ATTACH_STAGE=%s\n' "$stage"; }
cleanup() {
 rc=$?
 if (( rc != 0 )); then
   printf 'ATTACH_FAILED_STAGE=%s EXIT=%s\n' "$stage" "$rc" >&2
   # Only exact disposable fixture container names; no production logs or inspect env.
   for name in "$pg" "$auth" "$rest" "$storage" "$realtime" "$gateway" "$edge"; do
     [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.fixture"}}' "$name" 2>/dev/null || true)" == 1 ]] || continue
     docker inspect -f 'fixture={{.Name}} state={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$name" >&2 || true
     docker logs --tail 70 "$name" 2>&1 | sed -e "s/${pw:-__unused_fixture_pw__}/[fixture-password]/g" -e "s/${jwt:-__unused_fixture_secret__}/[fixture-JWT-secret]/g" -e "s/${anon:-__unused_fixture_anon__}/[fixture-anon]/g" -e "s/${service:-__unused_fixture_service__}/[fixture-service]/g" >&2 || true
   done
 fi
 for name in "$gateway" "$edge" "$realtime" "$storage" "$rest" "$auth" "$pg"; do docker rm -f -v "$name" >/dev/null 2>&1 || true; done
 docker network rm "$net" >/dev/null 2>&1 || true
 docker volume rm "$net-db-data" "$net-db-config" "$net-storage-data" "$net-deno" >/dev/null 2>&1 || true
 # Only remove the exact directory generated above.
 if [[ "$work" == /tmp/"$net".* ]]; then rm -rf -- "$work"; fi
 exit "$rc"
}
trap cleanup EXIT
# Copy only reviewed source files necessary for this one Edge route. No .env,
# private keys, runtime config, secrets, unrelated function folders or symlinks.
mkdir "$work/functions"
business_mode="${SPARK_BUSINESS_FIXTURE_MODE:-legacy}"
[[ "$business_mode" == legacy || "$business_mode" == business-unavailable ]] || exit 65
subdirs=(main _shared minutes-attachment-upload)
[[ "$business_mode" == legacy ]] || subdirs+=(task-attachment-upload)
for sub in "${subdirs[@]}"; do
 [[ -d "$source/$sub" && ! -L "$source/$sub" ]] || exit 65
 while IFS= read -r -d '' f; do
   rel="${f#"$source"/}"
   case "$rel" in
      *.ts|*.tsx|*.js|*.mjs|*/deno.json|*/deno.jsonc|*/deno.lock|*/import_map.json)
          mkdir -p -- "$work/functions/$(dirname "$rel")"
          cp -- "$f" "$work/functions/$rel" ;;
   esac
 done < <(find "$source/$sub" -type f -print0)
done
for cfg in deno.json deno.jsonc deno.lock import_map.json; do
 [[ ! -f "$source/$cfg" || -L "$source/$cfg" ]] || cp -- "$source/$cfg" "$work/functions/$cfg"
done
[[ -f "$work/functions/main/index.ts" && -f "$work/functions/minutes-attachment-upload/index.ts" ]] || exit 65
mark isolated_network
 docker network create --internal --label spark.asvs.fixture=1 "$net" >/dev/null
for v in "$net-db-data" "$net-db-config" "$net-storage-data" "$net-deno"; do docker volume create --label spark.asvs.fixture=1 "$v" >/dev/null; done
run(){ docker run --pull=never --label spark.asvs.fixture=1 --network "$net" "$@"; }
pw="$(openssl rand -hex 24)"; jwt="$(openssl rand -hex 32)"
# All generated credentials belong only to the fixture. They are never printed.
export TEST_JWT_SECRET="$jwt"
readarray -t keys < <(python3 - <<'PY'
import os,base64,json,time,hmac,hashlib
def b64(x): return base64.urlsafe_b64encode(x).rstrip(b"=")
for role in ("anon","service_role"):
 raw=b64(b'{"alg":"HS256","typ":"JWT"}')+b"."+b64(json.dumps({"role":role,"iss":"supabase","iat":int(time.time()),"exp":int(time.time())+7200}).encode())
 print((raw+b"."+b64(hmac.new(os.environ["TEST_JWT_SECRET"].encode(),raw,hashlib.sha256).digest())).decode())
PY
)
unset TEST_JWT_SECRET
anon="${keys[0]}"; service="${keys[1]}"
# Start native Postgres in its own named data volume. Use pinned test image and fresh PGDATA.
mark postgres_start
# Same environment names and explicit postgres command as upstream compose for this exact image.
run -d --name "$pg" --network-alias db --memory 2g --shm-size 256m \
 -e POSTGRES_HOST=/var/run/postgresql -e PGPORT=5432 -e POSTGRES_PORT=5432 \
 -e "PGPASSWORD=$pw" -e "POSTGRES_PASSWORD=$pw" -e PGDATABASE=postgres -e POSTGRES_DB=postgres \
 -e "JWT_SECRET=$jwt" -e JWT_EXP=3600 -e PGDATA=/var/lib/postgresql/data \
 -v "$net-db-data:/var/lib/postgresql/data" -v "$net-db-config:/etc/postgresql-custom" \
 "$dbimg" postgres -c config_file=/etc/postgresql/postgresql.conf -c log_min_messages=warning -c wal_level=logical >/dev/null
for i in $(seq 1 90); do
 [[ "$(docker inspect -f '{{.State.Running}}' "$pg")" == true ]] || { echo POSTGRES_EXITED; exit 67; }
 docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1 && break
 sleep 2
done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null
mark postgres_roles
db_admin=postgres
if [[ "$(docker exec "$pg" psql -U postgres -d postgres -XAt -c "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" != t ]]; then
 db_admin=supabase_admin
fi
[[ "$(docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" == t ]]
# Native Supabase role conventions. On a vendor image roles may already exist; do not overwrite privileges.
docker exec -i "$pg" psql -U "$db_admin" -d postgres -v ON_ERROR_STOP=1 <<SQL >/dev/null
DO \$\$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN CREATE ROLE authenticator NOINHERIT LOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin LOGIN CREATEROLE; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin LOGIN CREATEROLE; END IF;
END \$\$;
ALTER ROLE authenticator PASSWORD '$pw';
ALTER ROLE supabase_auth_admin PASSWORD '$pw';
ALTER ROLE supabase_storage_admin PASSWORD '$pw';
GRANT anon,authenticated,service_role TO authenticator,supabase_storage_admin;
CREATE SCHEMA IF NOT EXISTS auth AUTHORIZATION supabase_auth_admin;
CREATE SCHEMA IF NOT EXISTS storage AUTHORIZATION supabase_storage_admin;
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
-- Keep native vendor auth functions unchanged. Plain PG fixture fallback only.
DO \$block\$ BEGIN
 IF to_regprocedure('auth.jwt()') IS NULL THEN
   EXECUTE 'CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS \$f\$ SELECT COALESCE(NULLIF(current_setting(''request.jwt.claims'',true),''''),''{}'')::jsonb \$f\$';
 END IF;
 IF to_regprocedure('auth.uid()') IS NULL THEN
   EXECUTE 'CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS \$f\$ SELECT NULLIF(auth.jwt()->>''sub'','''')::uuid \$f\$';
 END IF;
 IF to_regprocedure('auth.role()') IS NULL THEN
   EXECUTE 'CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS \$f\$ SELECT auth.jwt()->>''role'' \$f\$';
 END IF;
END \$block\$;
-- Fixture-only ownership alignment: vendor image initializes helper definitions
-- before GoTrue applies its native migrations. GoTrue must own the helpers it replaces.
ALTER SCHEMA auth OWNER TO supabase_auth_admin;
ALTER SCHEMA storage OWNER TO supabase_storage_admin;
DO \$owners\$
DECLARE signature text;
BEGIN
 FOREACH signature IN ARRAY ARRAY['auth.jwt()','auth.uid()','auth.role()','auth.email()'] LOOP
   IF to_regprocedure(signature) IS NOT NULL THEN
     EXECUTE format('ALTER FUNCTION %s OWNER TO supabase_auth_admin',to_regprocedure(signature));
   END IF;
 END LOOP;
END \$owners\$;
GRANT USAGE ON SCHEMA auth TO supabase_storage_admin;
SQL
mark auth_start
run -d --name "$auth" --network-alias auth --memory 512m \
 -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://gateway:8000/auth/v1 \
 -e GOTRUE_SITE_URL=http://gateway:8000 -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_NAMESPACE=auth \
 -e "GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:$pw@db:5432/postgres?sslmode=disable" \
 -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e "GOTRUE_JWT_SECRET=$jwt" -e GOTRUE_JWT_EXP=3600 \
 -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true -e GOTRUE_PASSWORD_MIN_LENGTH=8 \
 -e GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true "$authimg" >/dev/null
mark auth_ready
run --rm --entrypoint python3 "$pyimg" -B -c 'import urllib.request,time
for i in range(90):
 try:
  if urllib.request.urlopen("http://auth:9999/health",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Native auth not ready")'
mark rest_start
run -d --name "$rest" --network-alias rest --memory 512m \
 -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" "$restimg" >/dev/null
mark rest_ready
run --rm --entrypoint python3 "$pyimg" -B -c 'import urllib.request,time,urllib.error
for i in range(60):
 try:
  if urllib.request.urlopen("http://rest:3000/",timeout=3).status==200: break
 except urllib.error.HTTPError as e:
  if e.code in (401,403): break
 except Exception: pass
 time.sleep(2)
else: raise SystemExit("Native PostgREST not ready")'
mark storage_start
run -d --name "$storage" --network-alias storage --memory 1g \
 -e "ANON_KEY=$anon" -e "SERVICE_KEY=$service" -e "PGRST_JWT_SECRET=$jwt" -e "AUTH_JWT_SECRET=$jwt" -e POSTGREST_URL=http://rest:3000 -e STORAGE_PUBLIC_URL=http://gateway:8000 -e REQUEST_ALLOW_X_FORWARDED_PATH=true \
 -e "DATABASE_URL=postgres://supabase_storage_admin:$pw@db:5432/postgres" -e STORAGE_BACKEND=file \
 -e FILE_STORAGE_BACKEND_PATH=/var/lib/storage -e FILE_SIZE_LIMIT=52428800 -e TENANT_ID=stub -e REGION=stub -e GLOBAL_S3_BUCKET=stub \
 -e ENABLE_IMAGE_TRANSFORMATION=false -v "$net-storage-data:/var/lib/storage" "$oldstorage" >/dev/null
# Let native migration histories initialize normally, then restore only application/native policy DDL.
mark storage_ready
run --rm --entrypoint python3 "$pyimg" -B -c 'import urllib.request,time
for i in range(60):
 try:
  if urllib.request.urlopen("http://auth:9999/health",timeout=3).status==200 and urllib.request.urlopen("http://storage:5000/status",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Native auth/storage not ready")'
mark realtime_schema
# Real upstream tenant migrations initialize realtime.send() and its partitions.
# No stub or live tenant records are copied. Native v2.174.6 contract used in
# test_realtime_runtime.sh, adapted to the vendor database's existing roles.
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <<SQL >/dev/null
DO \$rt\$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_admin') THEN CREATE ROLE supabase_admin LOGIN SUPERUSER; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_realtime_admin') THEN CREATE ROLE supabase_realtime_admin NOINHERIT NOLOGIN NOREPLICATION; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN CREATE PUBLICATION supabase_realtime; END IF;
END \$rt\$;
ALTER ROLE supabase_admin PASSWORD '$pw';
CREATE SCHEMA IF NOT EXISTS realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA IF NOT EXISTS _realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA IF NOT EXISTS extensions AUTHORIZATION supabase_admin;
ALTER SCHEMA realtime OWNER TO supabase_admin;
ALTER SCHEMA _realtime OWNER TO supabase_admin;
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
mark realtime_start
rt_gcm="$(openssl rand -hex 16)"; rt_secret="$(openssl rand -hex 64)"
run -d --name "$realtime" --network-alias realtime-dev.supabase-realtime --memory 1g \
 -e PORT=4000 -e DB_HOST=db -e DB_PORT=5432 -e DB_USER=supabase_admin -e "DB_PASSWORD=$pw" -e DB_NAME=postgres -e DB_IP_VERSION=ipv4 \
 -e 'DB_AFTER_CONNECT_QUERY=SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime -e "DB_ENC_KEY_GCM=$rt_gcm" \
 -e "API_JWT_SECRET=$jwt" -e "METRICS_JWT_SECRET=$jwt" -e "SECRET_KEY_BASE=$rt_secret" \
 -e ERL_AFLAGS='-proto_dist inet_tcp' -e APP_NAME=realtime -e REGION=us-east-1 -e SEED_SELF_HOST=true -e SELF_HOST_TENANT_NAME=realtime-dev -e SELF_HOST_TENANT_DB_HOST=db -e SELF_HOST_TENANT_DB_PORT=5432 -e RUN_JANITOR=true \
 -e CLUSTER_STRATEGIES='' -e GEN_RPC_SOCKET_IP=127.0.0.1 -e RLIMIT_NOFILE=10000 "$oldrt" >/dev/null
mark realtime_ready
run --rm -i -e "TEST_SERVICE=$service" --entrypoint python3 "$pyimg" -B - <<'PY'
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
 if docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "select to_regclass('realtime.messages') is not null and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null" | grep -qx t; then break; fi
 sleep 2
done
docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "select to_regclass('realtime.messages') is not null and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null" | grep -qx t
docker stop -t 15 "$realtime" >/dev/null
echo NATIVE_REALTIME_SCHEMA_PASS
mark restore_extensions
 # Accept earlier metadata-only exports too: system schema creation is never valid.
sed -E 's/CREATE SCHEMA IF NOT EXISTS (pg_[A-Za-z0-9_]+|information_schema);[[:space:]]*//g' "$schema/extensions.sql" | docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 >/dev/null
mark restore_app_schema
# Enforce schema-only at restore too; skip just the already-created public schema.
docker cp "$schema/app-schema.dump" "$pg:/tmp/spark-asvs-app-schema.dump"
docker exec "$pg" pg_restore -l /tmp/spark-asvs-app-schema.dump > "$work/restore.list"
# Skip schema/extension definitions only if already present, never their app tables/ACLs.
while IFS= read -r existing; do
 [[ "$existing" =~ ^[[:alnum:]_]+$ ]] || exit 66
 sed -i -E "/ SCHEMA - ${existing} /d" "$work/restore.list"
done < <(docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "SELECT nspname FROM pg_namespace WHERE nspname IN ('public','private','extensions')")
while IFS= read -r existing; do
 [[ "$existing" =~ ^[[:alnum:]_-]+$ ]] || exit 66
 sed -i -E "/ EXTENSION - ${existing}([[:space:]]|$)/d" "$work/restore.list"
done < <(docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "SELECT extname FROM pg_extension")
docker cp "$work/restore.list" "$pg:/tmp/spark-asvs-restore.list"
docker exec "$pg" pg_restore -U "$db_admin" -d postgres --schema-only --exit-on-error --use-list=/tmp/spark-asvs-restore.list /tmp/spark-asvs-app-schema.dump >/dev/null
mark restore_native_policies
 docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <"$schema/native-policies.sql" >/dev/null
docker exec "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 -c "ALTER ROLE authenticator SET pgrst.db_pre_request='public.spark_assert_live_session_v1'; NOTIFY pgrst,'reload config'; NOTIFY pgrst,'reload schema';" >/dev/null
if [[ -n "$pre_sql" ]]; then
 mark pre_fixture_sql
 docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <"$pre_sql"
 echo PRE_FIXTURE_SQL_PASS
fi
policy_sql="select schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check from pg_policies where (schemaname='storage' and tablename in ('objects','buckets')) or (schemaname='realtime' and tablename='messages') order by 1,2,3"
docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "$policy_sql" >"$work/policy-before"
mark storage_upgrade_real
docker rm -f "$storage" >/dev/null
run -d --name "$storage" --network-alias storage --memory 1g \
 -e "ANON_KEY=$anon" -e "SERVICE_KEY=$service" -e "PGRST_JWT_SECRET=$jwt" -e "AUTH_JWT_SECRET=$jwt" -e POSTGREST_URL=http://rest:3000 -e STORAGE_PUBLIC_URL=http://gateway:8000 -e REQUEST_ALLOW_X_FORWARDED_PATH=true \
 -e "DATABASE_URL=postgres://supabase_storage_admin:$pw@db:5432/postgres" -e STORAGE_BACKEND=file \
 -e FILE_STORAGE_BACKEND_PATH=/var/lib/storage -e FILE_SIZE_LIMIT=52428800 -e TENANT_ID=stub -e REGION=stub -e GLOBAL_S3_BUCKET=stub \
 -e ENABLE_IMAGE_TRANSFORMATION=false -v "$net-storage-data:/var/lib/storage" "$storageimg" >/dev/null

run --rm --entrypoint python3 "$pyimg" -B -c 'import urllib.request,time
for i in range(60):
 try:
  if urllib.request.urlopen("http://auth:9999/health",timeout=3).status==200 and urllib.request.urlopen("http://storage:5000/status",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Native auth/storage not ready")'

mark realtime_upgrade_real
docker rm "$realtime" >/dev/null
run -d --name "$realtime" --network-alias realtime-dev.supabase-realtime --memory 1g \
 -e PORT=4000 -e DB_HOST=db -e DB_PORT=5432 -e DB_USER=supabase_admin -e "DB_PASSWORD=$pw" -e DB_NAME=postgres -e DB_IP_VERSION=ipv4 \
 -e 'DB_AFTER_CONNECT_QUERY=SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime -e "DB_ENC_KEY_GCM=$rt_gcm" \
 -e "API_JWT_SECRET=$jwt" -e "METRICS_JWT_SECRET=$jwt" -e "SECRET_KEY_BASE=$rt_secret" \
 -e ERL_AFLAGS='-proto_dist inet_tcp' -e APP_NAME=realtime -e REGION=us-east-1 -e SEED_SELF_HOST=true -e SELF_HOST_TENANT_NAME=realtime-dev -e SELF_HOST_TENANT_DB_HOST=db -e SELF_HOST_TENANT_DB_PORT=5432 -e RUN_JANITOR=true \
 -e CLUSTER_STRATEGIES='' -e GEN_RPC_SOCKET_IP=127.0.0.1 -e RLIMIT_NOFILE=10000 "$rtimg" >/dev/null

run --rm -i -e "TEST_SERVICE=$service" --entrypoint python3 "$pyimg" -B - <<'PY'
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
 if docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "select to_regclass('realtime.messages') is not null and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null" | grep -qx t; then break; fi
 sleep 2
done
docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "select to_regclass('realtime.messages') is not null and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null" | grep -qx t

# Validate native storage RLS after upgraded service startup and ensure policy metadata is preserved.
docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "select count(*)=2 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='storage' and c.relname in ('objects','buckets') and c.relrowsecurity" | grep -qx t
docker exec "$pg" psql -U "$db_admin" -d postgres -XAt -c "$policy_sql" >"$work/policy-after"
cmp -s "$work/policy-before" "$work/policy-after"
echo STATEFUL_MIGRATIONS_PASS
mark copy_deno_cache
# Populate fresh disposable DENO cache volume from a reviewed offline source (never attach live volume).
run --rm --user 0:0 --entrypoint python3 -v "$cache:/seed:ro" -v "$net-deno:/dest" "$pyimg" -B -c 'import shutil;shutil.copytree("/seed","/dest",dirs_exist_ok=True)'
mark gateway_start
# Python gateway forwards real HTTP; no authorization, byte or policy emulation.
cp -- "$(dirname "$0")/attachment_fixture_gateway.py" "$work/gateway.py"
run -d --name "$gateway" --network-alias gateway --memory 256m --user 0:0 --cap-drop ALL --security-opt no-new-privileges --read-only \
 -v "$work/gateway.py:/fixture_gateway.py:ro" --entrypoint python3 "$pyimg" -B /fixture_gateway.py >/dev/null
mark edge_start
# Spark offline-safe router explicitly rejects VERIFY_JWT=true. Match its real
# supported config; workers still verify authorization via requireFullAuthAccess
# and the test requires both anonymous denial and outsider denial.
run -d --name "$edge" --network-alias edge --memory 1g \
 -e SUPABASE_URL=http://gateway:8000 -e SUPABASE_PUBLIC_URL=http://gateway:8000 -e "SUPABASE_DB_URL=postgres://postgres:$pw@db:5432/postgres" -e "SUPABASE_ANON_KEY=$anon" -e "SUPABASE_SERVICE_ROLE_KEY=$service" \
 -e "JWT_SECRET=$jwt" -e VERIFY_JWT=false -e SPARK_ALLOWED_ORIGINS=http://gateway:8000 -e DENO_DIR=/root/.cache/deno \
 -v "$work/functions:/home/deno/functions:ro" -v "$net-deno:/root/.cache/deno" \
 --entrypoint edge-runtime "$edgeimg" start --user-worker-request-idle-timeout 150000 --main-service /home/deno/functions/main >/dev/null
mark edge_readiness
cp -- "$(dirname "$0")/attachment_edge_readiness.py" "$work/edge_readiness.py"
run --rm -e "FIXTURE_ANON=$anon" --user 0:0 --cap-drop ALL --security-opt no-new-privileges --read-only \
 -v "$work/edge_readiness.py:/edge_readiness.py:ro" --entrypoint python3 "$pyimg" -B /edge_readiness.py startup
mark signup_fixture
# Fixture creation: auth via native GoTrue, no user credential from production.
run --rm -i -e "FIXTURE_ANON=$anon" -e "FIXTURE_SERVICE=$service" --entrypoint python3 "$pyimg" -B - >"$work/fixture.json" <<'PY'
import json,os,urllib.request,time,uuid
base="http://gateway:8000"
for i in range(60):
 try:
  if urllib.request.urlopen(base+"/auth/v1/health",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Gateway auth not ready")
fixture={"anon_key":os.environ["FIXTURE_ANON"],"service_token":os.environ["FIXTURE_SERVICE"],"minute_id":str(uuid.uuid4()),"task_id":str(uuid.uuid4()),"origin":base}
for actor in ("owner","outsider"):
 email=f"spark-attachment-{actor}@example.invalid"
 data=json.dumps({"email":email,"password":uuid.uuid4().hex+"-fixture"}).encode()
 req=urllib.request.Request(base+"/auth/v1/signup",data,{"apikey":fixture["anon_key"],"Content-Type":"application/json"})
 with urllib.request.urlopen(req,timeout=10) as r: result=json.load(r)
 fixture[actor+"_token"]=result["access_token"]
 fixture[actor+"_id"]=result["user"]["id"]
print(json.dumps(fixture))
PY
# psql variables contain only synthetic UUIDs, never auth tokens.
mapfile -t ids < <(python3 - "$work/fixture.json" <<'PY'
import json,sys,uuid
d=json.load(open(sys.argv[1]))
for k in ("owner_id","outsider_id","minute_id","task_id"): print(str(uuid.UUID(d[k])))
PY
)
mark seed_fixture
 docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 \
 -v owner_id="${ids[0]}" -v outsider_id="${ids[1]}" -v minute_id="${ids[2]}" -v task_id="${ids[3]}" <"$seed" >/dev/null
mark edge_authenticated_readiness
run --rm -i --user 0:0 --cap-drop ALL --security-opt no-new-privileges --read-only \
 -v "$work/edge_readiness.py:/edge_readiness.py:ro" --entrypoint python3 "$pyimg" -B /edge_readiness.py authenticated <"$work/fixture.json"
mark native_attachment_tests
bash "$(dirname "$0")/attachment_native.sh" "$net" gateway "$pyimg" "$work/fixture.json" "$business_mode"
