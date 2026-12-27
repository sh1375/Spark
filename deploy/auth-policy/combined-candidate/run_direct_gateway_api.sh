#!/usr/bin/env bash
# Execute real TLS/Edge/Auth API acceptance in proxy's isolated namespace,
# independently of browser installation. Reuse unchanged assertions from
# source probe; only separate the browser portion.
set -euo pipefail
set +x
umask 077
[[ "$(hostname -s)" == spark-pentest && "$PWD" == /root/spark-gateway-fixture-20261227 ]] || exit 65
source fixture-runtime.env
source fixture-edge.env
[[ "$(docker network inspect -f '{{.Internal}} {{index .Labels "spark.asvs.edge-fixture"}}' "$NET_ID")" == "true 1" ]] || exit 65
for id in "$PG_ID" "$AUTH_ID" "$EDGE_ID" "$PROXY_ID" "$REST_ID"; do
 [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.edge-fixture"}} {{.State.Running}}' "$id")" == "1 true" ]] || { echo "FAIL: isolated service not running"; exit 1; }
done
src=/tmp/spark-combined-3e16aa8/deploy/auth-policy/combined-candidate/edge_browser_probe.py
python3 - "$src" >edge-api-probe.py <<'PY'
import sys,pathlib
s=pathlib.Path(sys.argv[1]).read_text()
assert s.count("with sync_playwright() as p:")==1
prefix=s.split("with sync_playwright() as p:")[0]
assert prefix.count("from playwright.sync_api import sync_playwright")==1
print(prefix.replace("from playwright.sync_api import sync_playwright",""))
print("print('Actual Edge/Auth/TLS API portion PASS; browser and full protected services remain separate.')")
PY
docker run --rm --pull=never --network "container:$PROXY_ID" --memory 256m \
  -e SPARK_TEST_APP_ORIGIN=https://spark-app.localhost:18443 -e SPARK_TEST_AUTH_ORIGIN=https://spark-auth.localhost:19443 \
  -e SPARK_TEST_NATIVE_CLIENT=spark-test-browser -e "SPARK_TEST_EMAIL=$FIXTURE_EMAIL" -e "SPARK_TEST_PASSWORD=$FIXTURE_PASSWORD" \
  -e "SPARK_TEST_ANON_KEY=$ANON_KEY" -e SPARK_TEST_CA=/fixture/ca.crt \
  -v "$PWD/tls/ca.crt:/fixture/ca.crt:ro" -v "$PWD/edge-api-probe.py:/fixture/probe.py:ro" \
  --entrypoint sh python:3.13-slim -c 'printf "127.0.0.1 spark-app.localhost spark-auth.localhost\n" >> /etc/hosts; exec python3 -B /fixture/probe.py'
# Schema check is a boolean, no IDs or credential material reported.
docker exec "$PG_ID" psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1 -c \
"select count(*)>0 and bool_and(length(code_hash)=64 and length(state_hash)=64) from private.spark_password_code_gateway_context;"
