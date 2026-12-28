#!/usr/bin/env bash
# Real isolated Docker IPv4/IPv6 + host namespace firewall acceptance.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd)"
envoy=envoyproxy/envoy:v1.39.6
python=python:3.13-slim
native=supabase/realtime:v2.190.20
tmp="$(mktemp -d)"
project="spark-rt-tls-$$"
net="$project-net"
owner="$project-owner"; rt="$project-rt"; control="$project-control"; gateway="$project-gateway"; wrong="$project-wrong"; pg="$project-db"
work="/run/spark/realtime-tls/$project"
att="$work/attestation"
cleanup(){
  rc=$?
  if [[ "$rc" != 0 ]]; then
    for c in "$owner" "$rt" "$gateway" "$wrong"; do
      if docker container inspect "$c" >/dev/null 2>&1; then
        echo "Fixture diagnostic: $c"
        docker inspect --format '{{json .State}}' "$c" || true
        docker logs --tail 160 "$c" 2>&1 || true
      fi
    done
  fi
  docker rm -f -v "$wrong" "$gateway" "$rt" "$owner" "$control" "$pg" >/dev/null 2>&1 || true
  if [[ "$work" == /run/spark/realtime-tls/spark-rt-tls-[0-9]* && ! -L "$work" ]]; then
    sudo rm -f "$att/ready" "$work/lock"
    for pin in "$work"/pins/*; do
      [[ -e "$pin" && "$(basename "$pin")" =~ ^[0-9]+$ && ! -L "$pin" ]] || continue
      sudo umount "$pin" || true
      sudo rm -f "$pin"
    done
    sudo rmdir "$work/pins" "$att" "$work" 2>/dev/null || true
  fi
  docker network rm "$net" >/dev/null 2>&1 || true
  if [[ -d "$tmp" && "$tmp" == /tmp/* ]]; then rm -rf -- "$tmp"; fi
}
trap cleanup EXIT
sudo install -d -m 755 "$att"
python3 "$root/deploy/security/internal_pki.py" init-ca "$tmp/ca"
python3 "$root/deploy/security/internal_pki.py" csr "$tmp/csr" --name realtime-tls --dns realtime-tls
python3 "$root/deploy/security/internal_pki.py" issue "$tmp/ca" "$tmp/csr/service.csr" "$tmp/leaf" --purpose server --days 1 --dns realtime-tls
cp "$tmp/csr/service.key" "$tmp/leaf/service.crt" "$tmp/"
python3 "$root/deploy/security/internal_pki.py" csr "$tmp/gw-csr" --name gateway --dns gateway
python3 "$root/deploy/security/internal_pki.py" issue "$tmp/ca" "$tmp/gw-csr/service.csr" "$tmp/gw-leaf" --purpose server --days 1 --dns gateway
cat >"$tmp/server.py" <<'PY'
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import socket
class Server(ThreadingHTTPServer):
    address_family=socket.AF_INET6
    def server_bind(self):
        self.socket.setsockopt(socket.IPPROTO_IPV6,socket.IPV6_V6ONLY,0)
        super().server_bind()
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200);self.end_headers();self.wfile.write(b"REALTIME_TLS_OK")
    def log_message(self,*a):pass
Server(("::",4000),Handler).serve_forever()
PY
cat >"$tmp/native-entrypoint.sh" <<'SH'
#!/bin/sh
exec python -B /fixture/server.py
SH
# Synthetic code only; the capability-free root fixture must not rely on DAC override.
chmod 0644 "$tmp/native-entrypoint.sh" "$tmp/server.py"
cat >"$tmp/cds.template.yaml" <<'YAML'
resources:
  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: realtime
    connect_timeout: 2s
    type: STRICT_DNS
    load_assignment:
      cluster_name: realtime
      endpoints:
        - lb_endpoints:
            - endpoint:
                address:
                  socket_address:
                    address: realtime
                    port_value: 4000
YAML
python3 "$root/deploy/security/realtime_upstream_tls.py" "$tmp/cds.template.yaml" "$tmp/cds.yaml"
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
                upgrade_configs:
                  - upgrade_type: websocket
                route_config:
                  name: probe
                  virtual_hosts:
                    - name: probe
                      domains: ['*']
                      routes:
                        - match: {prefix: '/'}
                          route: {cluster: realtime, host_rewrite_literal: realtime-dev.supabase-realtime, timeout: 0s}
                http_filters:
                  - name: envoy.filters.http.router
                    typed_config:
                      '@type': type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
  clusters:
"""+body+'\n'
# In addition to the existing HTTP test listener, the gateway fixture has a
# real CA-verified HTTPS/WSS listener with the same routing and upgrade policy.
start=config.index("    - name: fixture\n")
end=config.index("  clusters:\n")
listener=config[start:end].replace("name: fixture\n","name: fixture_tls\n",1).replace("port_value: 8100","port_value: 8445",1)
listener=listener.replace("        - filters:\n", """        - transport_socket:
            name: envoy.transport_sockets.tls
            typed_config:
              '@type': type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext
              common_tls_context:
                tls_params:
                  tls_minimum_protocol_version: TLSv1_2
                  tls_maximum_protocol_version: TLSv1_3
                tls_certificates:
                  - certificate_chain:
                      filename: /etc/envoy/fixture-gateway.crt
                    private_key:
                      filename: /etc/envoy/fixture-gateway.key
          filters:
""",1)
Path(sys.argv[2]).write_text(config[:end]+listener+config[end:])
Path(sys.argv[3]).write_text(config.replace("exact: realtime-tls","exact: wrong.invalid"))
PY
docker network create --internal --ipv6 --subnet "fd42:$(openssl rand -hex 2):$(openssl rand -hex 2)::/64" "$net" >/dev/null
# Positive control: both network families really reach an unguarded dual-stack service.
docker run -d --name "$control" --network "$net" -v "$tmp/server.py:/fixture/server.py:ro" "$python" python -B /fixture/server.py >/dev/null
read -r control4 control6 <<<"$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}}{{end}}' "$control")"
docker run --rm -i --network "$net" -e "TEST_IPV4=$control4" -e "TEST_IPV6=$control6" "$python" python -B - <<'PY'
import os,time
from urllib.request import urlopen
for host in (os.environ["TEST_IPV4"],"["+os.environ["TEST_IPV6"]+"]"):
    for _ in range(20):
        try:
            assert urlopen("http://"+host+":4000/",timeout=2).read()==b"REALTIME_TLS_OK"
            break
        except OSError:time.sleep(1)
    else:raise SystemExit("IPv4/IPv6 positive control failed")
print("REALTIME_DUAL_STACK_POSITIVE_CONTROL_PASS")
PY
start_owner(){
  docker run -d --name "$owner" --network "$net" --network-alias realtime-tls \
    --label "com.docker.compose.project=$project" --label com.docker.compose.service=realtime-tls \
    --restart=no --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m \
    -v "$root/deploy/security/realtime_tls_sidecar.yaml:/etc/envoy/realtime-tls.yaml:ro" \
    -v "$tmp/service.crt:/etc/envoy/spark-realtime-tls/service.crt:ro" -v "$tmp/service.key:/etc/envoy/spark-realtime-tls/service.key:ro" \
    --entrypoint envoy "$envoy" -c /etc/envoy/realtime-tls.yaml --log-level warning >/dev/null
}
gate="$root/deploy/security/realtime_tls_entrypoint.sh"
native_refused(){
  set +e
  docker run --rm --network "container:$owner" --cap-drop NET_ADMIN --entrypoint /bin/sh \
     -v "$gate:/spark-realtime-gate.sh:ro" -v "$att:/spark-realtime-attest:ro" \
     "$native" /spark-realtime-gate.sh /app/bin/server
  code=$?
  set -e
  [[ "$code" == 78 ]]
}
start_owner
native_refused
echo REALTIME_NATIVE_ENTRYPOINT_UNATTESTED_REFUSED
ownerid="$(docker inspect --format '{{.Id}}' "$owner")"
sudo python3 "$root/deploy/security/realtime_tls_attest.py" --owner "$ownerid" --project "$project"
docker run -d --name "$rt" --network "container:$owner" --restart=no --cap-drop ALL \
  --label "com.docker.compose.project=$project" --label com.docker.compose.service=realtime \
  -v "$gate:/spark-realtime-gate.sh:ro" -v "$att:/spark-realtime-attest:ro" \
  -v "$tmp/native-entrypoint.sh:/docker-entrypoint.sh:ro" -v "$tmp/server.py:/fixture/server.py:ro" \
  --entrypoint /bin/sh "$python" /spark-realtime-gate.sh >/dev/null
for attempt in $(seq 1 10); do
  if docker exec "$rt" python -B -c 'from urllib.request import urlopen; assert urlopen("http://127.0.0.1:4000/",timeout=1).read()==b"REALTIME_TLS_OK"' >/dev/null 2>&1; then echo REALTIME_LOOPBACK_READY; break; fi
  sleep 1
done
read -r owner4 owner6 <<<"$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}}{{end}}' "$owner")"
for fixture in gateway wrong; do
  n="$gateway"; if [[ "$fixture" == wrong ]]; then n="$wrong"; fi
  docker run -d --name "$n" --network "$net" --network-alias "$fixture" --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m -v "$tmp/$fixture.yaml:/etc/envoy/gateway.yaml:ro" -v "$tmp/ca/ca.crt:/etc/envoy/spark-realtime-trust/ca.crt:ro" -v "$tmp/gw-leaf/service.crt:/etc/envoy/fixture-gateway.crt:ro" -v "$tmp/gw-csr/service.key:/etc/envoy/fixture-gateway.key:ro" --entrypoint envoy "$envoy" -c /etc/envoy/gateway.yaml >/dev/null
done
docker run --rm -i --network "$net" -e "TEST_IPV4=$owner4" -e "TEST_IPV6=$owner6" -v "$tmp/ca/ca.crt:/ca.crt:ro" "$python" python -B - <<'PY'
from urllib.request import urlopen
from urllib.error import HTTPError,URLError
import os,ssl,time
ctx=ssl.create_default_context(cafile="/ca.crt")
for url in ("https://realtime-tls:5444/","http://gateway:8100/"):
    last=None
    for _ in range(10):
        try:
            assert urlopen(url,context=ctx if url.startswith("https:") else None,timeout=2).read()==b"REALTIME_TLS_OK"
            print("TLS positive fixture",url)
            break
        except Exception as exc:last=type(exc).__name__+": "+str(exc);time.sleep(1)
    else:raise SystemExit("TLS fixture unavailable: "+url+" "+str(last))
for host in (os.environ["TEST_IPV4"],"["+os.environ["TEST_IPV6"]+"]"):
    try:urlopen("http://"+host+":4000/",timeout=2)
    except HTTPError:raise SystemExit("Raw listener was reached")
    except (OSError,URLError):pass
    else:raise SystemExit("Raw listener bypass")
for url,context in [("http://realtime-tls:5444/",None),("https://realtime-tls:5444/",ssl.create_default_context())]:
    try:urlopen(url,context=context,timeout=2)
    except HTTPError:raise SystemExit("Unexpected HTTP response on invalid transport")
    except (OSError,URLError):pass
    else:raise SystemExit("Unexpected transport acceptance")
try:urlopen("http://wrong:8100/",timeout=5)
except HTTPError as exc:assert exc.code==503
else:raise SystemExit("Gateway incorrect SAN accepted")
print("REALTIME_TLS_RAW_IPV4_IPV6_DENIED")
PY

# Native data plane with disposable vendor PostgreSQL and exact current Realtime.
# Stop synthetic service before reattesting the existing network namespace.
docker rm -f "$rt" >/dev/null
sudo python3 "$root/deploy/security/realtime_tls_attest.py" --owner "$ownerid" --project "$project"
pw="$(openssl rand -hex 24)"; jwt="$(openssl rand -hex 32)"
docker run -d --name "$pg" --network "$net" --network-alias db --memory 2g --shm-size 256m \
 -e POSTGRES_HOST=/var/run/postgresql -e PGPORT=5432 -e POSTGRES_PORT=5432 \
 -e "PGPASSWORD=$pw" -e "POSTGRES_PASSWORD=$pw" -e PGDATABASE=postgres -e POSTGRES_DB=postgres \
 -e "JWT_SECRET=$jwt" -e JWT_EXP=3600 -e PGDATA=/var/lib/postgresql/data \
 supabase/postgres:17.6.1.136 postgres -c config_file=/etc/postgresql/postgresql.conf -c wal_level=logical -c log_min_messages=warning >/dev/null
for i in $(seq 1 60); do docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 2; done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null
read -r db4 db6 <<<"$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}}{{end}}' "$pg")"
# Prove egress from the isolated owner namespace itself in both families.
# The pinned tenant DB driver prefers AAAA when both A and AAAA resolve.
docker run --rm -i --network "container:$owner" --cap-drop ALL -e "TEST_DB4=$db4" -e "TEST_DB6=$db6" "$python" python -B - <<'PY'
import os,socket
for host in (os.environ["TEST_DB4"],os.environ["TEST_DB6"]):
    with socket.create_connection((host,5432),timeout=5):pass
print("REALTIME_DUAL_STACK_DB_EGRESS_PASS")
PY
db_admin=postgres
[[ "$(docker exec "$pg" psql -U postgres -d postgres -XAtc "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" == t ]] || db_admin=supabase_admin
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_admin') THEN CREATE ROLE supabase_admin LOGIN SUPERUSER; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_realtime_admin') THEN CREATE ROLE supabase_realtime_admin NOINHERIT NOLOGIN NOREPLICATION; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='dashboard_user') THEN CREATE ROLE dashboard_user NOLOGIN; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA IF NOT EXISTS _realtime AUTHORIZATION supabase_admin;
CREATE SCHEMA IF NOT EXISTS extensions AUTHORIZATION supabase_admin;
CREATE SCHEMA IF NOT EXISTS auth;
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
GRANT USAGE ON SCHEMA auth TO anon,authenticated,service_role;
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
docker exec "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 -c "ALTER ROLE supabase_admin PASSWORD '$pw';" >/dev/null
# Exact self-hosted/v0.8.7 original entrypoint behavior, with an explicit
# synthetic cookie; no modifications to the image or release binary.
cat >"$tmp/realtime-original-entrypoint.sh" <<'SH'
#!/bin/sh
set -e
if [ -z "${RELEASE_COOKIE:-}" ]; then
  RELEASE_COOKIE="$(openssl rand -hex 28)"
  export RELEASE_COOKIE
fi
exec /usr/bin/tini -s -g -- /app/run.sh "$@"
SH
chmod 0644 "$tmp/realtime-original-entrypoint.sh"
docker run -d --name "$rt" --network "container:$owner" --restart=no --cap-drop NET_ADMIN --memory 1g \
  --label "com.docker.compose.project=$project" --label com.docker.compose.service=realtime \
  -e PORT=4000 -e DB_HOST=db -e DB_PORT=5432 -e DB_USER=supabase_admin -e "DB_PASSWORD=$pw" -e DB_NAME=postgres -e DB_IP_VERSION=ipv4 \
  -e 'DB_AFTER_CONNECT_QUERY=SET search_path TO _realtime' -e DB_ENC_KEY=supabaserealtime -e "DB_ENC_KEY_GCM=$(openssl rand -hex 16)" \
  -e "API_JWT_SECRET=$jwt" -e "METRICS_JWT_SECRET=$jwt" -e "SECRET_KEY_BASE=$(openssl rand -hex 64)" \
  -e "RELEASE_COOKIE=$(openssl rand -hex 28)" -e ERL_AFLAGS='-proto_dist inet_tcp' -e APP_NAME=realtime -e REGION=us-east-1 \
  -e SEED_SELF_HOST=true -e SELF_HOST_TENANT_NAME=realtime-dev -e SELF_HOST_TENANT_DB_HOST=db -e SELF_HOST_TENANT_DB_PORT=5432 \
  -e RUN_JANITOR=true -e CLUSTER_STRATEGIES='' -e GEN_RPC_SOCKET_IP=127.0.0.1 -e REALTIME_IP_VERSION=ipv4 -e RLIMIT_NOFILE=10000 \
  -v "$gate:/spark-realtime-gate.sh:ro" -v "$att:/spark-realtime-attest:ro" -v "$tmp/realtime-original-entrypoint.sh:/docker-entrypoint.sh:ro" \
  --entrypoint /bin/sh "$native" /spark-realtime-gate.sh /app/bin/server >/dev/null
# Activate actual tenant migrations over the verified gateway HTTPS path.
docker run --rm -i --network "$net" -e "TEST_JWT=$jwt" -v "$tmp/ca/ca.crt:/ca.crt:ro" "$python" python -B - <<'PY'
import os,time,urllib.request,ssl,json,hmac,hashlib,base64
def enc(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
data=enc(b'{"alg":"HS256","typ":"JWT"}')+b"."+enc(json.dumps({"role":"service_role","aud":"authenticated","exp":int(time.time())+900}).encode())
token=(data+b"."+enc(hmac.new(os.environ["TEST_JWT"].encode(),data,hashlib.sha256).digest())).decode()
ctx=ssl.create_default_context(cafile="/ca.crt")
for _ in range(90):
    try:
        req=urllib.request.Request("https://gateway:8445/api/tenants/realtime-dev/health",headers={"Authorization":"Bearer "+token})
        with urllib.request.urlopen(req,context=ctx,timeout=3) as response:
            data=json.load(response).get("data",{})
            if response.status==200 and data.get("healthy") is True:break
    except Exception:pass
    time.sleep(2)
else: raise SystemExit("Native Realtime HTTPS tenant never reported healthy")
print("REALTIME_NATIVE_HTTPS_HEALTH_PASS")
PY
for i in $(seq 1 60); do
  if docker exec "$pg" psql -U "$db_admin" -d postgres -XAtc "select to_regclass('realtime.messages') is not null" | grep -qx t; then break; fi
  sleep 2
done
docker exec "$pg" psql -U "$db_admin" -d postgres -XAtc "select to_regclass('realtime.messages') is not null" | grep -qx t
docker stop -t 15 "$rt" >/dev/null
docker exec -i "$pg" psql -U "$db_admin" -d postgres -X -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA realtime TO authenticated;
GRANT SELECT,INSERT ON realtime.messages TO authenticated;
CREATE POLICY fixture_private_realtime_read ON realtime.messages FOR SELECT TO authenticated
 USING(auth.uid() IN ('11111111-1111-4111-8111-111111111111'::uuid,'22222222-2222-4222-8222-222222222222'::uuid));
CREATE POLICY fixture_private_realtime_write ON realtime.messages FOR INSERT TO authenticated
 WITH CHECK(auth.uid() IN ('11111111-1111-4111-8111-111111111111'::uuid,'22222222-2222-4222-8222-222222222222'::uuid));
COMMIT;
SQL
# Refresh attestation for the controlled restart, preserving the exact owner.
sudo python3 "$root/deploy/security/realtime_tls_attest.py" --owner "$ownerid" --project "$project"
docker start "$rt" >/dev/null
docker run --rm -i --network "$net" -e "TEST_JWT=$jwt" -e "TEST_IPV4=$owner4" -e "TEST_IPV6=$owner6" -v "$tmp/ca/ca.crt:/ca.crt:ro" \
  -v "$root/tests/audit/realtime_tls_native_probe.py:/fixture/probe.py:ro" "$python" python -B /fixture/probe.py
docker rm -f "$rt" "$owner" >/dev/null
start_owner
native_refused
echo REALTIME_NATIVE_ENTRYPOINT_STALE_NAMESPACE_REFUSED
