#!/usr/bin/env bash
# Real isolated Envoy with a synthetic route. No production config or user data.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
name="spark-tls-probe-$$"
proxy="spark-tls-upstream-$$"
net="spark-tls-test-$$"
cleanup(){ docker rm -f "$proxy" >/dev/null 2>&1 || true; docker rm -f "$name" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; if [[ -d "$tmp" && "$tmp" == /tmp/* ]]; then rm -rf -- "$tmp"; fi; }
trap cleanup EXIT
python3 "$root/deploy/security/internal_pki.py" init-ca "$tmp/ca"
python3 "$root/deploy/security/internal_pki.py" csr "$tmp/csr" --name spark-gateway --ip 127.0.0.1 --dns auth
python3 "$root/deploy/security/internal_pki.py" issue "$tmp/ca" "$tmp/csr/service.csr" "$tmp/leaf" --purpose server --days 1 --ip 127.0.0.1 --dns auth
mkdir -m 700 "$tmp/tls"
cp "$tmp/csr/service.key" "$tmp/leaf/service.crt" "$tmp/tls/"
cat > "$tmp/lds.template.yaml" <<'YAML'
resources:
  - '@type': type.googleapis.com/envoy.config.listener.v3.Listener
    name: supabase
    address:
      socket_address:
        address: 0.0.0.0
        port_value: 8000
    filter_chains:
      - filters:
          - name: envoy.filters.network.http_connection_manager
            typed_config:
              '@type': type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager
              stat_prefix: fixture
              route_config:
                name: fixture
                virtual_hosts:
                  - name: fixture
                    domains: ['*']
                    routes:
                      - match: {prefix: '/'}
                        direct_response:
                          status: 200
                          body: {inline_string: 'SPARK_TLS_OK'}
              http_filters:
                - name: envoy.filters.http.router
                  typed_config:
                    '@type': type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
YAML
python3 "$root/deploy/security/envoy_internal_tls.py" "$tmp/lds.template.yaml" "$tmp/lds.yaml"
# For the fixture, Envoy receives static Listener resources. The production
# gateway loads the same resources via its existing LDS file.
python3 - "$tmp/lds.yaml" "$tmp/config.yaml" <<'PY'
import sys
from pathlib import Path
src=Path(sys.argv[1]).read_text().splitlines()
assert src[0]=='resources:'
body='\n'.join('  '+line if line else '' for line in src[1:])
# Strip the xDS resource type only at the two listener list heads. All TLS
# and HTTP typed_configs remain unchanged.
body=body.replace("    - '@type': type.googleapis.com/envoy.config.listener.v3.Listener\n      name:", "    - name:")
Path(sys.argv[2]).write_text('static_resources:\n  listeners:\n'+body+'\n')
PY
docker run -d --name "$name" --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m \
  -v "$tmp/config.yaml:/etc/envoy/fixture.yaml:ro" -v "$tmp/tls:/etc/envoy/spark-internal-tls:ro" \
  -p 127.0.0.1::8443 -p 127.0.0.1::8000 --entrypoint envoy envoyproxy/envoy:v1.39.6 -c /etc/envoy/fixture.yaml
p="$(docker port "$name" 8443/tcp | cut -d: -f2)"
plain="$(docker port "$name" 8000/tcp | cut -d: -f2)"
ready=false
for attempt in $(seq 1 30); do
  if [[ "$(curl --noproxy '*' -fsS --max-time 2 --cacert "$tmp/ca/ca.crt" "https://127.0.0.1:$p/" 2>/dev/null || true)" == SPARK_TLS_OK ]]; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then docker logs "$name"; exit 1; fi
[[ "$(curl --noproxy '*' -fsS --max-time 5 "http://127.0.0.1:$plain/")" == SPARK_TLS_OK ]]
[[ "$(curl --noproxy '*' -fsS --tlsv1.2 --tls-max 1.2 --max-time 5 --cacert "$tmp/ca/ca.crt" "https://127.0.0.1:$p/")" == SPARK_TLS_OK ]]
if curl --noproxy '*' -fsS --max-time 5 --cacert "$tmp/ca/ca.crt" "http://127.0.0.1:$p/"; then echo 'Plaintext accepted on TLS listener'; exit 1; fi
if curl --noproxy '*' -fsS --max-time 5 "https://127.0.0.1:$p/"; then echo 'Untrusted CA accepted'; exit 1; fi
if curl --noproxy '*' -fsS --max-time 5 --resolve "wrong.invalid:$p:127.0.0.1" --cacert "$tmp/ca/ca.crt" "https://wrong.invalid:$p/"; then echo 'Incorrect SAN accepted'; exit 1; fi
echo ENVoy_TLS_LISTENER_PASS

# Verify Envoy-to-service TLS using the same CA, the exact SAN matcher and a
# real Envoy upstream cluster. The destination exposes the test route only.
docker network create "$net" >/dev/null
docker network connect --alias auth "$net" "$name"
cat > "$tmp/cds.template.yaml" <<'YAML'
resources:
  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: auth
    connect_timeout: 2s
    type: STRICT_DNS
    load_assignment:
      cluster_name: auth
      endpoints:
        - lb_endpoints:
            - endpoint:
                address:
                  socket_address: {address: auth, port_value: 8443}
YAML
python3 "$root/deploy/security/envoy_internal_tls.py" --auth-upstream "$tmp/cds.template.yaml" "$tmp/cds.yaml"
python3 - "$tmp/cds.yaml" "$tmp/proxy.yaml" <<'PY'
import sys
from pathlib import Path
src=Path(sys.argv[1]).read_text().splitlines()
assert src[0]=='resources:'
body='\n'.join('  '+line if line else '' for line in src[1:])
body=body.replace("    - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster\n      name:","    - name:")
config="""static_resources:
  listeners:
    - name: test_ingress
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
                          route: {cluster: auth}
                http_filters:
                  - name: envoy.filters.http.router
                    typed_config:
                      '@type': type.googleapis.com/envoy.extensions.filters.http.router.v3.Router
  clusters:
"""
Path(sys.argv[2]).write_text(config+body+'\n')
PY
docker run -d --name "$proxy" --network "$net" --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m \
  -v "$tmp/proxy.yaml:/etc/envoy/fixture.yaml:ro" -v "$tmp/ca/ca.crt:/etc/envoy/spark-auth-trust/ca.crt:ro" \
  -p 127.0.0.1::8100 --entrypoint envoy envoyproxy/envoy:v1.39.6 -c /etc/envoy/fixture.yaml
up="$(docker port "$proxy" 8100/tcp | cut -d: -f2)"
ready=false
for attempt in $(seq 1 30); do
  if [[ "$(curl --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:$up/" 2>/dev/null||true)" == SPARK_TLS_OK ]]; then ready=true; break; fi
  sleep 1
done
if [[ "$ready" != true ]]; then docker logs "$proxy"; exit 1; fi
echo ENVOY_AUTH_UPSTREAM_TLS_PASS
