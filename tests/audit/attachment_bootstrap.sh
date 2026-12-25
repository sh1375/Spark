#!/usr/bin/env bash
# Disposable, actual Supabase runtime. No production service/volume/credential reuse.
set -euo pipefail
[[ $# == 10 ]] || { echo "Usage: $0 DB_IMAGE AUTH_IMAGE REST_IMAGE STORAGE_IMAGE EDGE_IMAGE PYTHON_IMAGE SCHEMA_DIR FUNCTIONS_DIR DENO_CACHE_DIR SEED_SQL"; exit 64; }
dbimg="$1"; authimg="$2"; restimg="$3"; storageimg="$4"; edgeimg="$5"; pyimg="$6"
schema="$(realpath -e "$7")"; source="$(realpath -e "$8")"; cache="$(realpath -e "$9")"; seed="$(realpath -e "${10}")"
for img in "$dbimg" "$authimg" "$restimg" "$storageimg" "$edgeimg" "$pyimg"; do docker image inspect "$img" >/dev/null; done
[[ -d "$schema" && -d "$source/main" && -d "$source/minutes-attachment-upload" && -d "$cache" && -f "$seed" && -f "$schema/app-schema.dump" && -f "$schema/native-policies.sql" && -f "$schema/extensions.sql" && "$(stat -c %a "$schema")" == 700 ]] || exit 65
# No accidental use of production cache/edge writable bind mounts. Copy reviewed source/cache to disposable staging.
umask 077
suffix="$(openssl rand -hex 6)"; net="spark-asvs-attachment-$suffix"; work="$(mktemp -d "/tmp/$net.XXXXXX")"
pg="$net-db"; auth="$net-auth"; rest="$net-rest"; storage="$net-storage"; edge="$net-edge"; gateway="$net-gateway"
cleanup() {
 rc=$?
 for name in "$gateway" "$edge" "$storage" "$rest" "$auth" "$pg"; do docker rm -f -v "$name" >/dev/null 2>&1 || true; done
 docker network rm "$net" >/dev/null 2>&1 || true
 docker volume rm "$net-db-data" "$net-storage-data" "$net-deno" >/dev/null 2>&1 || true
 # Only remove the exact directory generated above.
 if [[ "$work" == /tmp/"$net".* ]]; then rm -rf -- "$work"; fi
 exit "$rc"
}
trap cleanup EXIT
# Copy only reviewed source files necessary for this one Edge route. No .env,
# private keys, runtime config, secrets, unrelated function folders or symlinks.
mkdir "$work/functions"
for sub in main _shared minutes-attachment-upload; do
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
docker network create --internal --label spark.asvs.fixture=1 "$net" >/dev/null
for v in "$net-db-data" "$net-storage-data" "$net-deno"; do docker volume create --label spark.asvs.fixture=1 "$v" >/dev/null; done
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
run -d --name "$pg" --network-alias db --memory 2g -e "POSTGRES_PASSWORD=$pw" -e "JWT_SECRET=$jwt" \
 -e PGDATA=/var/lib/postgresql/data/pgdata -v "$net-db-data:/var/lib/postgresql/data" "$dbimg" >/dev/null
for i in $(seq 1 60); do docker exec "$pg" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 2; done
docker exec "$pg" pg_isready -U postgres >/dev/null
# Native Supabase role conventions. On a vendor image roles may already exist; do not overwrite privileges.
docker exec -i "$pg" psql -U postgres -d postgres -v ON_ERROR_STOP=1 <<SQL >/dev/null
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
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS \$f\$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims',true),''),'{}')::jsonb \$f\$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS \$f\$ SELECT NULLIF(auth.jwt()->>'sub','')::uuid \$f\$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS \$f\$ SELECT auth.jwt()->>'role' \$f\$;
GRANT USAGE ON SCHEMA auth TO supabase_storage_admin;
SQL
run -d --name "$auth" --network-alias auth --memory 512m \
 -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://gateway:8000/auth/v1 \
 -e GOTRUE_SITE_URL=http://gateway:8000 -e GOTRUE_DB_DRIVER=postgres -e GOTRUE_DB_NAMESPACE=auth \
 -e "GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:$pw@db:5432/postgres?sslmode=disable" \
 -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e "GOTRUE_JWT_SECRET=$jwt" -e GOTRUE_JWT_EXP=3600 \
 -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true -e GOTRUE_PASSWORD_MIN_LENGTH=8 \
 -e GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true "$authimg" >/dev/null
run -d --name "$rest" --network-alias rest --memory 512m \
 -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" "$restimg" >/dev/null
run -d --name "$storage" --network-alias storage --memory 1g \
 -e "ANON_KEY=$anon" -e "SERVICE_KEY=$service" -e "PGRST_JWT_SECRET=$jwt" -e POSTGREST_URL=http://rest:3000 \
 -e "DATABASE_URL=postgres://supabase_storage_admin:$pw@db:5432/postgres" -e STORAGE_BACKEND=file \
 -e FILE_STORAGE_BACKEND_PATH=/var/lib/storage -e FILE_SIZE_LIMIT=52428800 -e TENANT_ID=stub -e REGION=stub -e GLOBAL_S3_BUCKET=stub \
 -e ENABLE_IMAGE_TRANSFORMATION=false -v "$net-storage-data:/var/lib/storage" "$storageimg" >/dev/null
# Let native migration histories initialize normally, then restore only application/native policy DDL.
run --rm --entrypoint python3 "$pyimg" -B -c 'import urllib.request,time
for i in range(60):
 try:
  if urllib.request.urlopen("http://auth:9999/health",timeout=3).status==200 and urllib.request.urlopen("http://storage:5000/status",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Native auth/storage not ready")'
docker exec -i "$pg" psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 <"$schema/extensions.sql" >/dev/null
# Enforce schema-only at restore too; skip just the already-created public schema.
docker cp "$schema/app-schema.dump" "$pg:/tmp/spark-asvs-app-schema.dump"
docker exec "$pg" pg_restore -l /tmp/spark-asvs-app-schema.dump | sed -E '/ SCHEMA - public /d' >"$work/restore.list"
docker cp "$work/restore.list" "$pg:/tmp/spark-asvs-restore.list"
docker exec "$pg" pg_restore -U postgres -d postgres --schema-only --exit-on-error --use-list=/tmp/spark-asvs-restore.list /tmp/spark-asvs-app-schema.dump >/dev/null
docker exec -i "$pg" psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 <"$schema/native-policies.sql" >/dev/null
docker exec "$pg" psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 -c "ALTER ROLE authenticator SET pgrst.db_pre_request='public.spark_assert_live_session_v1'; NOTIFY pgrst,'reload config'; NOTIFY pgrst,'reload schema';" >/dev/null
# Populate fresh disposable DENO cache volume from a reviewed offline source (never attach live volume).
run --rm --user 0:0 --entrypoint python3 -v "$cache:/seed:ro" -v "$net-deno:/dest" "$pyimg" -B -c 'import shutil;shutil.copytree("/seed","/dest",dirs_exist_ok=True)'
# Python gateway forwards real HTTP; no authorization, byte or policy emulation.
cp -- "$(dirname "$0")/attachment_fixture_gateway.py" "$work/gateway.py"
run -d --name "$gateway" --network-alias gateway --memory 256m --user 0:0 --cap-drop ALL --security-opt no-new-privileges --read-only \
 -v "$work/gateway.py:/fixture_gateway.py:ro" --entrypoint python3 "$pyimg" -B /fixture_gateway.py >/dev/null
run -d --name "$edge" --network-alias edge --memory 1g \
 -e SUPABASE_URL=http://gateway:8000 -e "SUPABASE_ANON_KEY=$anon" -e "SUPABASE_SERVICE_ROLE_KEY=$service" \
 -e "JWT_SECRET=$jwt" -e VERIFY_JWT=true -e SPARK_ALLOWED_ORIGINS=http://gateway:8000 -e DENO_DIR=/root/.cache/deno \
 -v "$work/functions:/home/deno/functions:ro" -v "$net-deno:/root/.cache/deno" \
 --entrypoint edge-runtime "$edgeimg" start --main-service /home/deno/functions/main >/dev/null
# Fixture creation: auth via native GoTrue, no user credential from production.
run --rm -i -e "FIXTURE_ANON=$anon" --entrypoint python3 "$pyimg" -B - >"$work/fixture.json" <<'PY'
import json,os,urllib.request,time,uuid
base="http://gateway:8000"
for i in range(60):
 try:
  if urllib.request.urlopen(base+"/auth/v1/health",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Gateway auth not ready")
fixture={"anon_key":os.environ["FIXTURE_ANON"],"minute_id":str(uuid.uuid4()),"task_id":str(uuid.uuid4()),"origin":base}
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
docker exec -i "$pg" psql -U postgres -d postgres -X -v ON_ERROR_STOP=1 \
 -v owner_id="${ids[0]}" -v outsider_id="${ids[1]}" -v minute_id="${ids[2]}" -v task_id="${ids[3]}" <"$seed" >/dev/null
bash "$(dirname "$0")/attachment_native.sh" "$net" gateway "$pyimg" "$work/fixture.json"
