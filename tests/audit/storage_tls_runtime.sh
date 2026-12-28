#!/usr/bin/env bash
# Synthetic loopback HTTP service with the unchanged production Envoy image.
# No production config, Storage database, users, secrets, or published listener.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd)"
envoy=envoyproxy/envoy:v1.39.6
python=python:3.13-slim
tmp="$(mktemp -d)"
net="spark-storage-tls-test-$$"
storage="$net-storage"; side="$net-side"; gateway="$net-gateway"; wrong="$net-wrong"
cleanup(){ docker rm -f "$wrong" "$gateway" "$side" "$storage" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; if [[ -d "$tmp" && "$tmp" == /tmp/* ]]; then rm -rf -- "$tmp"; fi; }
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
docker run -d --name "$storage" --network "$net" --network-alias storage "$python" python -B -c '
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import hashlib
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.end_headers();self.wfile.write(b"STORAGE_TLS_OK")
 def do_POST(self):
  data=self.rfile.read(int(self.headers["Content-Length"]))
  self.send_response(200);self.end_headers();self.wfile.write(hashlib.sha256(data).hexdigest().encode())
 def log_message(self,*a): pass
ThreadingHTTPServer(("127.0.0.1",5000),Handler).serve_forever()' >/dev/null
sideconf="$root/deploy/security/storage_tls_sidecar.yaml"
docker run -d --name "$side" --network "container:$storage" --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m -v "$sideconf:/etc/envoy/storage-tls.yaml:ro" -v "$tmp/service.crt:/etc/envoy/spark-storage-tls/service.crt:ro" -v "$tmp/service.key:/etc/envoy/spark-storage-tls/service.key:ro" --entrypoint envoy "$envoy" -c /etc/envoy/storage-tls.yaml >/dev/null
for fixture in gateway wrong; do
  n="$gateway"; if [[ "$fixture" == wrong ]]; then n="$wrong"; fi
  docker run -d --name "$n" --network "$net" --network-alias "$fixture" --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m -v "$tmp/$fixture.yaml:/etc/envoy/gateway.yaml:ro" -v "$tmp/ca/ca.crt:/etc/envoy/spark-storage-trust/ca.crt:ro" --entrypoint envoy "$envoy" -c /etc/envoy/gateway.yaml >/dev/null
done
docker run --rm -i --network "$net" -v "$tmp/ca/ca.crt:/ca.crt:ro" "$python" python -B - <<'PY'
from urllib.request import urlopen,Request
from urllib.error import HTTPError,URLError
import hashlib,ssl,time
ctx=ssl.create_default_context(cafile="/ca.crt")
for attempt in range(40):
    try:
        assert urlopen("https://storage:5443/status",context=ctx,timeout=2).read()==b"STORAGE_TLS_OK"
        assert urlopen("http://gateway:8100/",timeout=2).read()==b"STORAGE_TLS_OK"
        break
    except Exception:time.sleep(1)
else: raise SystemExit("TLS fixture unavailable")
for url,context in [("http://storage:5000/status",None),("http://storage:5443/status",None),("https://storage:5443/status",ssl.create_default_context())]:
    try: urlopen(url,context=context,timeout=3)
    except (OSError,URLError):pass
    else: raise SystemExit("Unexpected plaintext or untrusted TLS accepted")
try: urlopen("http://wrong:8100/",timeout=5)
except HTTPError as exc: assert exc.code==503
else: raise SystemExit("Gateway accepted incorrect SAN")
# Verify byte preserving TCP tunnel including a nontrivial upload body.
payload=bytes(range(256))*8192
actual=urlopen(Request("http://gateway:8100/upload",data=payload,method="POST"),timeout=10).read()
assert actual.decode()==hashlib.sha256(payload).hexdigest()
print("STORAGE_TLS_CROSS_CONTAINER_PASS")
PY
