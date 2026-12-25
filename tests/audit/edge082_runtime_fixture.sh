#!/usr/bin/env bash
# Synthetic, internal-only compatibility test; no app/user records or real credentials.
set -euo pipefail
[[ $# == 1 && -f "$1" ]] || exit 64
router="$1"
docker image inspect supabase/edge-runtime:v1.82.0 spark-scanner-local:v3 >/dev/null
suffix="$(openssl rand -hex 6)"
net="spark-edge082-fixture-$suffix"
ctr="$net-edge"
stage="$(mktemp -d /tmp/spark-edge082-fixture.XXXXXX)"
cleanup() {
  local rc=$?
  if [[ "$(docker inspect -f '{{index .Config.Labels "spark.fixture"}}' "$ctr" 2>/dev/null || true)" == "$suffix" ]]; then docker rm -f "$ctr" >/dev/null; fi
  if [[ "$(docker network inspect -f '{{index .Labels "spark.fixture"}}' "$net" 2>/dev/null || true)" == "$suffix" ]]; then docker network rm "$net" >/dev/null; fi
  if [[ "$stage" == /tmp/spark-edge082-fixture.* && -d "$stage" ]]; then rm -rf -- "$stage"; fi
  return "$rc"
}
trap cleanup EXIT
mkdir "$stage/main" "$stage/probe"
chmod 755 "$stage" "$stage/main" "$stage/probe"
install -m 0644 "$router" "$stage/main/index.ts"
printf '%s\n' 'https://spark.example.invalid' > "$stage/main/browser-origins"
printf '%s\n' '{}' > "$stage/deno.jsonc"
cat > "$stage/probe/index.ts" <<'TS'
Deno.serve(async (req) => Response.json({
  slug: Deno.env.get("SUPABASE_FUNCTION_SLUG"),
  originPolicy: Deno.env.get("SPARK_ALLOWED_ORIGINS"),
  body: await req.text(),
  internalHeaderRemoved: !req.headers.has("sb-api-key"),
  authorizationPreserved: req.headers.get("Authorization") === "Bearer synthetic-fixture-only",
}));
TS
chmod 644 "$stage/main/browser-origins" "$stage/deno.jsonc" "$stage/probe/index.ts"
docker network create --internal --label "spark.fixture=$suffix" "$net" >/dev/null
docker run -d --name "$ctr" --label "spark.fixture=$suffix" --network "$net" --network-alias edge \
  --memory 768m --cpus 1 --pids-limit 128 --security-opt no-new-privileges \
  -e VERIFY_JWT=false --mount "type=bind,src=$stage,dst=/home/deno/functions,readonly" \
  supabase/edge-runtime:v1.82.0 start --user-worker-request-idle-timeout 150000 --main-service /home/deno/functions/main >/dev/null
docker run --rm -i --network "$net" --memory 128m --cpus 0.5 --cap-drop ALL \
  --security-opt no-new-privileges --entrypoint python3 spark-scanner-local:v3 -B - <<'PY'
import json,time,urllib.request,urllib.error
def call(path,origin="https://spark.example.invalid"):
    req=urllib.request.Request("http://edge:9000"+path,data=b"synthetic upload bytes",headers={
        "Origin":origin,"Authorization":"Bearer synthetic-fixture-only","sb-api-key":"synthetic-fixture-header"
    },method="POST")
    try:
        with urllib.request.urlopen(req,timeout=10) as r: return r.status,r.headers,json.load(r)
    except urllib.error.HTTPError as e: return e.code,e.headers,json.load(e)
for _ in range(25):
    try:
        status,headers,result=call("/functions/v1/probe")
        if status==200: break
    except (OSError,ValueError): pass
    time.sleep(2)
else: raise SystemExit("fixture did not become ready")
assert result=={"slug":"probe","originPolicy":"https://spark.example.invalid",
    "body":"synthetic upload bytes","internalHeaderRemoved":True,"authorizationPreserved":True},result
print("EDGE082_BODY_ROUTE_POLICY_PASS")
status,headers,result=call("/probe")
assert status==200 and result["body"]=="synthetic upload bytes"
print("EDGE082_DIRECT_ROUTE_PASS")
status,headers,result=call("/functions/v1/not-found-fixture")
assert status in (500,503) and result.get("ref") and result.get("code")
assert "synthetic-fixture-header" not in repr(result)
assert headers.get("Access-Control-Allow-Origin")=="https://spark.example.invalid"
assert headers.get("sb-error-code")==result["code"]
status,headers,result=call("/functions/v1/not-found-fixture","https://untrusted.example.invalid")
assert status in (500,503) and headers.get("Access-Control-Allow-Origin") is None
print("EDGE082_ERROR_BOUNDARY_PASS")
PY
