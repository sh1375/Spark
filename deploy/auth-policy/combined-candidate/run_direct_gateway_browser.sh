#!/usr/bin/env bash
# Real browser callback only; API portion already ran independently.
set -euo pipefail
set +x
umask 077
[[ "$(hostname -s)" == spark-pentest && "$PWD" == /root/spark-gateway-fixture-20261227 ]] || exit 65
source fixture-runtime.env
source fixture-edge.env
[[ "$(docker network inspect -f '{{.Internal}} {{index .Labels "spark.asvs.edge-fixture"}}' "$NET_ID")" == "true 1" ]] || exit 65
for id in "$PG_ID" "$AUTH_ID" "$EDGE_ID" "$PROXY_ID" "$REST_ID"; do
 [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.edge-fixture"}} {{.State.Running}}' "$id")" == "1 true" ]] || exit 65
done
src=/tmp/spark-combined-3e16aa8/deploy/auth-policy/combined-candidate/edge_browser_probe.py
python3 - "$src" >edge-ui-probe.py <<'PY'
import sys,pathlib
s=pathlib.Path(sys.argv[1]).read_text()
a=s.index('for origin,route in')
b=s.index('with sync_playwright() as p:')
out=s[:a]+s[b:]
out=out.replace('page=context.new_page()', '''page=context.new_page()
    page.on("pageerror",lambda e: print("JS_ERROR", str(e).splitlines()[0][:180],flush=True))
    page.on("console",lambda m: print("CONSOLE", m.type, m.text.splitlines()[0][:180],flush=True) if m.type=="error" and ("Content Security Policy" in m.text or "Refused" in m.text or "Failed to load" in m.text) else None)
    page.on("requestfailed",lambda r:print("FAILED_REQUEST",urlsplit(r.url).hostname,urlsplit(r.url).path,r.failure,flush=True))
    page.on("response",lambda r:print("HTTP_ERROR",r.status,urlsplit(r.url).hostname,urlsplit(r.url).path,flush=True) if r.status>=400 else None)''')
out=out.replace('page.get_by_role("alert").wait_for(timeout=15000)', '''try:
        page.get_by_role("alert").wait_for(timeout=15000)
    except Exception:
        print("CALLBACK_STATE",urlsplit(page.url).hostname,urlsplit(page.url).path,"fragment_present",bool(urlsplit(page.url).fragment),flush=True)
        print("CALLBACK_BODY",page.locator("body").inner_text(timeout=1000)[:200],flush=True)
        raise''')
print(out)
PY
docker run --rm --pull=never --network "container:$PROXY_ID" --memory 2g --shm-size 512m \
 -e SPARK_TEST_APP_ORIGIN=https://spark-app.localhost:18443 -e SPARK_TEST_AUTH_ORIGIN=https://spark-auth.localhost:19443 \
 -e SPARK_TEST_NATIVE_CLIENT=spark-test-browser -e "SPARK_TEST_EMAIL=$FIXTURE_EMAIL" -e "SPARK_TEST_PASSWORD=$FIXTURE_PASSWORD" \
 -e "SPARK_TEST_ANON_KEY=$ANON_KEY" -e SPARK_TEST_CA=/fixture/ca.crt \
 -v "$PWD/tls/ca.crt:/fixture/ca.crt:ro" -v "$PWD/edge-ui-probe.py:/fixture/probe.py:ro" \
 --entrypoint bash spark-fixture-playwright:1.57.0 -c '
 set -e
 printf "127.0.0.1 spark-app.localhost spark-auth.localhost\n" >>/etc/hosts
 mkdir -m 700 -p /root/.pki/nssdb
 certutil -N -d sql:/root/.pki/nssdb --empty-password
 certutil -A -d sql:/root/.pki/nssdb -n SparkFixtureCA -t "C,," -i /fixture/ca.crt
 cp /fixture/ca.crt /usr/local/share/ca-certificates/spark-fixture.crt
 update-ca-certificates >/dev/null
 exec python3 -B /fixture/probe.py
 '
