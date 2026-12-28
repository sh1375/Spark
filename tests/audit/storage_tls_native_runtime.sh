#!/usr/bin/env bash
# Native pinned Storage + disposable PostgreSQL + real Envoy transport.
# No production config, user data, secrets, or published ports.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd)"
envoy=envoyproxy/envoy:v1.39.6
python=python:3.13-slim
tmp="$(mktemp -d)"
net="spark-storage-tls-test-$$"
storage="$net-storage"; side="$net-side"; gateway="$net-gateway"; wrong="$net-wrong"; pg="$net-db"
jwt="$(openssl rand -hex 32)"
pw="$(openssl rand -hex 24)"
cleanup(){ docker rm -f -v "$wrong" "$gateway" "$side" "$storage" "$pg" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; if [[ -d "$tmp" && "$tmp" == /tmp/* ]]; then rm -rf -- "$tmp"; fi; }
trap cleanup EXIT
python3 "$root/deploy/security/internal_pki.py" init-ca "$tmp/ca"
python3 "$root/deploy/security/internal_pki.py" csr "$tmp/csr" --name storage --dns storage
python3 "$root/deploy/security/internal_pki.py" issue "$tmp/ca" "$tmp/csr/service.csr" "$tmp/leaf" --purpose server --days 1 --dns storage
cp "$tmp/csr/service.key" "$tmp/leaf/service.crt" "$tmp/"
cat >"$tmp/cds.template.yaml" <<'YAML'
resources:
  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: storage
    connect_timeout: 2s
    type: STRICT_DNS
    load_assignment:
      cluster_name: storage
      endpoints:
        - lb_endpoints:
            - endpoint:
                address:
                  socket_address:
                    address: storage
                    port_value: 5000
YAML
python3 "$root/deploy/security/envoy_internal_tls.py" --storage-upstream "$tmp/cds.template.yaml" "$tmp/cds.yaml"
python3 - "$tmp/cds.yaml" "$tmp/gateway.yaml" "$tmp/wrong.yaml" <<'PY'
from pathlib import Path
import sys
body='\n'.join('  '+line if line else '' for line in Path(sys.argv[1]).read_text().splitlines()[1:])
body=body.replace("    - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster\n      name:","    - name:")
config="""static_resources:
  listeners:
    - name: fixture
      address:
        socket_address: {address: 0.0.0.0, port_value: 8100}
      filter_chains:
        - filters:
            - name: envoy.filters.network.http_connection_manager
              typed_config:
                '@type': type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
                stat_prefix: probe
                route_config:
                  name: probe
                  virtual_hosts:
                    - name: probe
                      domains: ['*']
                      routes:
                        - match: {prefix: '/'}
                          route: {cluster: storage}
                http_filters:
                  - name: envoy.filters.http.router
                    typed_config:
                      '@type': type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
  clusters:
"""+body+'\n'
Path(sys.argv[2]).write_text(config)
Path(sys.argv[3]).write_text(config.replace("exact: storage","exact: wrong.invalid"))
PY

docker network create --internal "$net" >/dev/null
db=supabase/postgres:17.6.1.136
storageimg=supabase/storage-api:v1.112.8
docker run -d --name "$pg" --network "$net" --network-alias db --memory 2g --shm-size 256m \
  -e POSTGRES_HOST=/var/run/postgresql -e PGPORT=5432 -e POSTGRES_PORT=5432 \
  -e "PGPASSWORD=$pw" -e "POSTGRES_PASSWORD=$pw" -e PGDATABASE=postgres -e POSTGRES_DB=postgres \
  -e "JWT_SECRET=$jwt" -e JWT_EXP=3600 -e PGDATA=/var/lib/postgresql/data \
  "$db" postgres -c config_file=/etc/postgresql/postgresql.conf -c log_min_messages=warning >/dev/null
for i in $(seq 1 60); do docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 2; done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null
db_admin=postgres
[[ "$(docker exec "$pg" psql -U postgres -d postgres -XAtc "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" == t ]] || db_admin=supabase_admin
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_storage_admin') THEN CREATE ROLE supabase_storage_admin LOGIN CREATEROLE; END IF;
END $$;
GRANT anon, authenticated, service_role TO supabase_storage_admin;
CREATE SCHEMA IF NOT EXISTS storage AUTHORIZATION supabase_storage_admin;
ALTER SCHEMA storage OWNER TO supabase_storage_admin;
CREATE SCHEMA IF NOT EXISTS auth;
GRANT USAGE ON SCHEMA auth TO supabase_storage_admin;
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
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
SQL
docker exec "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 -c "ALTER ROLE supabase_storage_admin PASSWORD '$pw';" >/dev/null
mint() {
  TEST_JWT="$jwt" TEST_ROLE="$1" python3 - <<'PY'
import os,json,base64,hmac,hashlib,time
def enc(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
a=enc(json.dumps({"alg":"HS256","typ":"JWT"}).encode())+b"."+enc(json.dumps({"role":os.environ["TEST_ROLE"],"aud":"authenticated","exp":int(time.time())+1800}).encode())
print((a+b"."+enc(hmac.new(os.environ["TEST_JWT"].encode(),a,hashlib.sha256).digest())).decode())
PY
}
anon="$(mint anon)"; service="$(mint service_role)"
docker run -d --name "$storage" --network "$net" --network-alias storage --memory 1g \
  -e "ANON_KEY=$anon" -e "SERVICE_KEY=$service" -e "AUTH_JWT_SECRET=$jwt" -e "PGRST_JWT_SECRET=$jwt" \
  -e "DATABASE_URL=postgres://supabase_storage_admin:$pw@db:5432/postgres" \
  -e STORAGE_PUBLIC_URL=https://storage:5443 -e FILE_SIZE_LIMIT=52428800 -e STORAGE_BACKEND=file \
  -e FILE_STORAGE_BACKEND_PATH=/tmp/spark-test-storage -e TENANT_ID=stub -e REGION=stub -e GLOBAL_S3_BUCKET=stub \
  -e IS_MULTITENANT=false -e ENABLE_IMAGE_TRANSFORMATION=false -e SERVER_HOST=127.0.0.1 -e HOST=127.0.0.1 "$storageimg" >/dev/null
ready=false
for i in $(seq 1 90); do
  if docker exec "$storage" wget --no-verbose --tries=1 --spider http://127.0.0.1:5000/status >/dev/null 2>&1; then ready=true; break; fi
  sleep 2
done
[[ "$ready" == true ]] || { echo "Pinned Storage failed startup"; docker logs --tail 30 "$storage"; exit 1; }
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <<'SQL'
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON storage.objects TO authenticated;
GRANT SELECT ON storage.buckets TO authenticated;
CREATE POLICY fixture_storage_bucket_read ON storage.buckets FOR SELECT TO authenticated
 USING (id='spark-fixture' AND auth.uid()='11111111-1111-4111-8111-111111111111'::uuid);
CREATE POLICY fixture_storage_read ON storage.objects FOR SELECT TO authenticated
 USING (bucket_id='spark-fixture' AND name='allowed.txt' AND auth.uid()='11111111-1111-4111-8111-111111111111'::uuid);
CREATE POLICY fixture_storage_insert ON storage.objects FOR INSERT TO authenticated
 WITH CHECK (bucket_id='spark-fixture' AND name='allowed.txt' AND auth.uid()='11111111-1111-4111-8111-111111111111'::uuid);
SQL
echo STORAGE_NATIVE_RLS_READY
sideconf="$root/deploy/security/storage_tls_sidecar.yaml"
docker run -d --name "$side" --network "container:$storage" --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m -v "$sideconf:/etc/envoy/storage-tls.yaml:ro" -v "$tmp/service.crt:/etc/envoy/spark-storage-tls/service.crt:ro" -v "$tmp/service.key:/etc/envoy/spark-storage-tls/service.key:ro" --entrypoint envoy "$envoy" -c /etc/envoy/storage-tls.yaml >/dev/null
for fixture in gateway wrong; do
  n="$gateway"; if [[ "$fixture" == wrong ]]; then n="$wrong"; fi
  docker run -d --name "$n" --network "$net" --network-alias "$fixture" --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m -v "$tmp/$fixture.yaml:/etc/envoy/gateway.yaml:ro" -v "$tmp/ca/ca.crt:/etc/envoy/spark-storage-trust/ca.crt:ro" --entrypoint envoy "$envoy" -c /etc/envoy/gateway.yaml >/dev/null
done

docker run --rm -i --network "$net" -e "TEST_JWT=$jwt" -v "$tmp/ca/ca.crt:/ca.crt:ro" "$python" python -B - <<'PY'
from urllib.request import urlopen,Request
from urllib.error import HTTPError,URLError
import hashlib,ssl,time,os,json,base64,hmac
ctx=ssl.create_default_context(cafile="/ca.crt")
for attempt in range(40):
    try:
        assert urlopen("https://storage:5443/status",context=ctx,timeout=2).status==200
        assert urlopen("http://gateway:8100/status",timeout=2).status==200
        break
    except Exception:time.sleep(1)
else: raise SystemExit("Native Storage TLS unavailable")
for url,context in [("http://storage:5000/status",None),("http://storage:5443/status",None),("https://storage:5443/status",ssl.create_default_context())]:
    try: urlopen(url,context=context,timeout=3)
    except HTTPError: raise SystemExit("Plaintext or invalid TLS reached HTTP application")
    except (OSError,URLError):pass
    else: raise SystemExit("Unexpected plaintext or untrusted TLS accepted")
try: urlopen("http://wrong:8100/status",timeout=5)
except HTTPError as exc: assert exc.code==503
else: raise SystemExit("Gateway accepted incorrect SAN")
def token(role,sub=None):
    def enc(b):return base64.urlsafe_b64encode(b).rstrip(b"=")
    claims={"role":role,"aud":"authenticated","exp":int(time.time())+900}
    if sub:claims["sub"]=sub
    data=enc(b'{"alg":"HS256","typ":"JWT"}')+b"."+enc(json.dumps(claims).encode())
    return (data+b"."+enc(hmac.new(os.environ["TEST_JWT"].encode(),data,hashlib.sha256).digest())).decode()
service=token("service_role")
user=token("authenticated","11111111-1111-4111-8111-111111111111")
other=token("authenticated","22222222-2222-4222-8222-222222222222")
anon=token("anon")
def request(method,path,bearer,data=None,typ="application/octet-stream"):
    return urlopen(Request("http://gateway:8100"+path,method=method,data=data,
        headers={"Authorization":"Bearer "+bearer,"Content-Type":typ}),timeout=15)
with request("POST","/bucket",service,json.dumps({"id":"spark-fixture","name":"spark-fixture","public":False}).encode(),"application/json") as r:
    assert r.status in (200,201)
payload=bytes(range(256))*8192
path="/object/spark-fixture/allowed.txt"
with request("POST",path,user,payload) as r:
    assert r.status in (200,201)
with request("GET","/object/authenticated/spark-fixture/allowed.txt",user) as r:
    assert hashlib.sha256(r.read()).digest()==hashlib.sha256(payload).digest()
for bearer in (other,anon):
    for method,url,data in [("GET","/object/authenticated/spark-fixture/allowed.txt",None),
                            ("POST","/object/spark-fixture/unauthorized.txt",b"denied")]:
        try:request(method,url,bearer,data)
        except HTTPError as exc:assert exc.code in (400,401,403,404)
        else:raise SystemExit("Native Storage allowed prohibited object access")
print("STORAGE_NATIVE_TLS_RLS_UPLOAD_DOWNLOAD_PASS")
PY
[[ "$(docker exec "$pg" psql -U "$db_admin" -d postgres -XAtc "SELECT count(*) FROM storage.objects WHERE bucket_id='spark-fixture' AND name='allowed.txt'")" == 1 ]]
[[ "$(docker exec "$pg" psql -U "$db_admin" -d postgres -XAtc "SELECT count(*) FROM storage.objects WHERE bucket_id='spark-fixture' AND name='unauthorized.txt'")" == 0 ]]
