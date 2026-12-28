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
owner="$project-owner"; rt="$project-rt"; control="$project-control"; gateway="$project-gateway"; wrong="$project-wrong"
work="/run/spark/realtime-tls/$project"
att="$work/attestation"
cleanup(){
  rc=$?
  if [[ "$rc" != 0 ]]; then
    for c in "$owner" "$rt" "$gateway" "$wrong"; do
      if docker container inspect "$c" >/dev/null 2>&1; then
        echo "Fixture diagnostic: $c"
        docker inspect --format '{{json .State}}' "$c" || true
        docker logs --tail 20 "$c" 2>&1 || true
      fi
    done
  fi
  docker rm -f -v "$wrong" "$gateway" "$rt" "$owner" "$control" >/dev/null 2>&1 || true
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
                route_config:
                  name: probe
                  virtual_hosts:
                    - name: probe
                      domains: ['*']
                      routes:
                        - match: {prefix: '/'}
                          route: {cluster: realtime}
                http_filters:
                  - name: envoy.filters.http.router
                    typed_config:
                      '@type': type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
  clusters:
"""+body+'\n'
Path(sys.argv[2]).write_text(config)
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
  docker run -d --name "$n" --network "$net" --network-alias "$fixture" --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m -v "$tmp/$fixture.yaml:/etc/envoy/gateway.yaml:ro" -v "$tmp/ca/ca.crt:/etc/envoy/spark-realtime-trust/ca.crt:ro" --entrypoint envoy "$envoy" -c /etc/envoy/gateway.yaml >/dev/null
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
docker rm -f "$rt" "$owner" >/dev/null
start_owner
native_refused
echo REALTIME_NATIVE_ENTRYPOINT_STALE_NAMESPACE_REFUSED
