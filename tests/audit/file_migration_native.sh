#!/usr/bin/env bash
# Schema-only native migration acceptance; no user signup/auth/session tests,
# Edge/Scanner, production mounts, credentials, data or network access.
set -euo pipefail
[[ $# == 7 ]] || { echo "Usage: $0 DB_IMAGE STORAGE_IMAGE AUTH_IMAGE REST_IMAGE REALTIME_IMAGE PYTHON_IMAGE SCHEMA_DIR"; exit 64; }
dbimg="$1"; storageimg="$2"; authimg="$3"; restimg="$4"; rtimg="$5"; pyimg="$6"
schema="$(realpath -e "$7")"
[[ -d "$schema" && "$(stat -c %a "$schema")" == 700 ]] || exit 65
for f in app-schema.dump native-policies.sql extensions.sql; do [[ -f "$schema/$f" && ! -L "$schema/$f" ]] || exit 65; done
for image in "$dbimg" "$storageimg" "$authimg" "$restimg" "$rtimg" "$pyimg"; do docker image inspect "$image" >/dev/null; done
# Require explicit reviewed local vendor versions; pin immutable IDs for execution.
[[ "$dbimg" == supabase/postgres:17.6.1.136 || "$dbimg" =~ ^sha256:[0-9a-f]{64}$ ]] || exit 65
[[ "$storageimg" == supabase/storage-api:v1.98.7 || "$storageimg" =~ ^sha256:[0-9a-f]{64}$ ]] || exit 65
for name in dbimg storageimg authimg restimg rtimg pyimg; do
 image="${!name}"; resolved="$(docker image inspect -f '{{.Id}}' "$image")"
 [[ "$resolved" =~ ^sha256:[0-9a-f]{64}$ ]] || exit 65
 if [[ "$name" == dbimg || "$name" == storageimg ]]; then
   expected=supabase/postgres:17.6.1.136; [[ "$name" == dbimg ]] || expected=supabase/storage-api:v1.98.7
   [[ "$image" == "$expected" || "$(docker image inspect -f '{{.Id}}' "$expected" 2>/dev/null || true)" == "$resolved" ]] || { echo REVIEWED_IMAGE_TAG_MISMATCH; exit 65; }
 fi
 printf -v "$name" '%s' "$resolved"
done
script_dir="$(cd "$(dirname "$0")" && pwd)"
repo="$(realpath -e "$script_dir/../..")"
umask 077
suffix="$(openssl rand -hex 6)"; net="spark-asvs-ddl-$suffix"; work="$(mktemp -d "/tmp/$net.XXXXXX")"
pg="$net-db"; auth="$net-auth"; rest="$net-rest"; storage="$net-storage"; realtime="$net-realtime"
stage=prepare
mark(){ stage="$1"; printf 'FILE_DDL_STAGE=%s\n' "$stage"; }
cleanup(){
 rc=$?
 if (( rc != 0 )); then
  printf 'FILE_DDL_FAILED_STAGE=%s EXIT=%s\n' "$stage" "$rc" >&2
  for name in "$pg" "$auth" "$rest" "$storage" "$realtime"; do
   [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.fixture"}}' "$name" 2>/dev/null || true)" == 1 ]] || continue
   docker inspect -f 'fixture={{.Name}} state={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' "$name" >&2 || true
   docker logs --tail 35 "$name" 2>&1 | sed -e "s/${pw:-__unused_fixture_pw__}/[fixture-password]/g" -e "s/${jwt:-__unused_fixture_secret__}/[fixture-JWT-secret]/g" -e "s/${anon:-__unused_fixture_anon__}/[fixture-anon]/g" -e "s/${service:-__unused_fixture_service__}/[fixture-service]/g" >&2 || true
  done
 fi
 for name in "$realtime" "$storage" "$rest" "$auth" "$pg"; do
  [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.fixture"}}' "$name" 2>/dev/null || true)" == 1 ]] || continue
  docker rm -f -v "$name" >/dev/null 2>&1 || true
 done
 for vol in "$net-db-data" "$net-db-config" "$net-storage-data"; do
  [[ "$(docker volume inspect -f '{{index .Labels "spark.asvs.fixture"}}' "$vol" 2>/dev/null || true)" == 1 ]] || continue
  docker volume rm "$vol" >/dev/null 2>&1 || true
 done
 if [[ "$(docker network inspect -f '{{index .Labels "spark.asvs.fixture"}}' "$net" 2>/dev/null || true)" == 1 ]]; then docker network rm "$net" >/dev/null 2>&1 || true; fi
 [[ "$work" != /tmp/"$net".* ]] || rm -rf -- "$work"
 exit "$rc"
}
trap cleanup EXIT
mark isolated_network
 docker network create --internal --label spark.asvs.fixture=1 "$net" >/dev/null
for v in "$net-db-data" "$net-db-config" "$net-storage-data"; do docker volume create --label spark.asvs.fixture=1 "$v" >/dev/null; done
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
 -e ENABLE_IMAGE_TRANSFORMATION=false -v "$net-storage-data:/var/lib/storage" "$storageimg" >/dev/null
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
run -d --name "$realtime" --network-alias realtime-dev.supabase-realtime --memory 1g \
 -e PORT=4000 -e DB_HOST=db -e DB_PORT=5432 -e DB_USER=supabase_admin -e "DB_PASSWORD=$pw" -e DB_NAME=postgres -e DB_IP_VERSION=ipv4 \
 -e 'DB_AFTER_CONNECT_QUERY=SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime -e "DB_ENC_KEY_GCM=$(openssl rand -hex 16)" \
 -e "API_JWT_SECRET=$jwt" -e "METRICS_JWT_SECRET=$jwt" -e "SECRET_KEY_BASE=$(openssl rand -hex 64)" \
 -e ERL_AFLAGS='-proto_dist inet_tcp' -e APP_NAME=realtime -e REGION=us-east-1 -e SEED_SELF_HOST=true -e SELF_HOST_TENANT_NAME=realtime-dev -e SELF_HOST_TENANT_DB_HOST=db -e SELF_HOST_TENANT_DB_PORT=5432 -e RUN_JANITOR=true \
 -e CLUSTER_STRATEGIES='' -e GEN_RPC_SOCKET_IP=127.0.0.1 -e RLIMIT_NOFILE=10000 "$rtimg" >/dev/null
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
if grep -Eq " TABLE DATA | SEQUENCE SET | BLOBS? | LARGE OBJECT " "$work/restore.list"; then echo BLOCKED_SCHEMA_CONTAINS_DATA; exit 65; fi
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
# The verified extraction may contain two live bucket CONFIG rows; omit these
# entirely and seed only controlled fixture bucket metadata below.
sed -E '/^INSERT INTO storage\.buckets\(/d' "$schema/native-policies.sql" >"$work/native-ddl.sql"
if grep -Eiq '^[[:space:]]*(INSERT[[:space:]]+INTO|COPY[[:space:]]|UPDATE[[:space:]]|DELETE[[:space:]]+FROM|TRUNCATE[[:space:]])' "$work/native-ddl.sql"; then echo BLOCKED_NATIVE_NON_DDL; exit 65; fi
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <"$work/native-ddl.sql" >/dev/null
# Native service initialization only; no auth users/session/REST probes.
docker stop -t 15 "$storage" "$auth" "$rest" >/dev/null

mark seed_synthetic_buckets
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM storage.buckets WHERE id IN ('minutes-attachments','task-attachments','portal-assets')) THEN
   RAISE EXCEPTION 'BLOCKED: unexpected existing fixture bucket';
 END IF;
 IF EXISTS(SELECT 1 FROM auth.users) OR EXISTS(SELECT 1 FROM storage.objects) THEN
   RAISE EXCEPTION 'BLOCKED: fixture unexpectedly contains user/object rows';
 END IF;
END $guard$;
INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES ('minutes-attachments','minutes-attachments',false,NULL,NULL),
       ('task-attachments','task-attachments',false,NULL,NULL);
SQL
mark dependencies
# Old schema exports may predate live-session helper. Never fake missing DDL.
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
DO $guard$ BEGIN
 IF to_regprocedure('private.is_current_session_fully_authorized()') IS NULL
 OR to_regprocedure('public.spark_session_is_live_v1()') IS NULL
 OR to_regprocedure('public._user_can_manage_minute_content(uuid)') IS NULL
 OR to_regprocedure('public._minutes_attachment_target_ok(uuid,uuid,uuid)') IS NULL
 THEN RAISE EXCEPTION 'BLOCKED: source schema lacks required native helper; restore actual prerequisite migration, not stubs'; END IF;
END $guard$;
SQL
mark migration_acceptance
# All three exact migration files are copied only into this disposable DB.
for f in 20261225140000_attachment_bucket_limits.sql 20261225150000_task_attachment_server_admission.sql 20261225150002_portal_raster_admission.sql; do
 [[ -f "$repo/supabase/migrations/$f" ]] || exit 65
 docker cp "$repo/supabase/migrations/$f" "$pg:/tmp/$f"
done
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 < "$script_dir/file_migration_native.sql"
echo FILE_DDL_NATIVE_ACCEPTANCE_PASS
