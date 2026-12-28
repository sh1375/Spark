#!/usr/bin/env bash
# Real Edge Runtime fixture only: never load actual application secrets or DB.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
name="spark-edge-scope-$$"
cleanup(){ docker rm -f "$name" >/dev/null 2>&1 || true; if [[ -d "$tmp" && "$tmp" == /tmp/* ]]; then rm -rf -- "$tmp"; fi; }
trap cleanup EXIT
mkdir -p "$tmp/main" "$tmp/password-login" "$tmp/admin-users" "$tmp/spark-health" "$tmp/csp-report"
cp "$root/deploy/spark-cli/edge-main/index.ts" "$tmp/main/index.ts"
printf '{}\n' >"$tmp/deno.jsonc"
printf 'https://spark.example.invalid\n' >"$tmp/main/browser-origins"
cat >"$tmp/password-login/index.ts" <<'TS'
Deno.serve(()=>Response.json({
  db: Boolean(Deno.env.get("SUPABASE_DB_URL")),
  passwordDb: Boolean(Deno.env.get("SPARK_PASSWORD_DB_URL")),
  accountDb: Boolean(Deno.env.get("SPARK_ACCOUNT_DB_URL")),
  smsDb: Boolean(Deno.env.get("SPARK_SMS_HANDOFF_DB_URL")),
  native: Boolean(Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_KEY")),
  service: Boolean(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")),
  unrelated: Boolean(Deno.env.get("UNRELATED_SECRET")),
  slug: Deno.env.get("SUPABASE_FUNCTION_SLUG"),
}));
TS
cat >"$tmp/admin-users/index.ts" <<'TS'
Deno.serve(()=>Response.json({
  db: Boolean(Deno.env.get("SUPABASE_DB_URL")),
  passwordDb: Boolean(Deno.env.get("SPARK_PASSWORD_DB_URL")),
  accountDb: Boolean(Deno.env.get("SPARK_ACCOUNT_DB_URL")),
  smsDb: Boolean(Deno.env.get("SPARK_SMS_HANDOFF_DB_URL")),
  native: Boolean(Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_KEY")),
  service: Boolean(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")),
  unrelated: Boolean(Deno.env.get("UNRELATED_SECRET")),
  slug: Deno.env.get("SUPABASE_FUNCTION_SLUG"),
}));
TS
cat >"$tmp/spark-health/index.ts" <<'TS'
Deno.serve(()=>Response.json({
  anon: Boolean(Deno.env.get("SUPABASE_ANON_KEY")),
  service: Boolean(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")),
  unrelated: Boolean(Deno.env.get("UNRELATED_SECRET")),
  slug: Deno.env.get("SUPABASE_FUNCTION_SLUG"),
}));
TS
cat >"$tmp/csp-report/index.ts" <<'TS'
Deno.serve(()=>Response.json({
  anon: Boolean(Deno.env.get("SUPABASE_ANON_KEY")),
  service: Boolean(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")),
  unrelated: Boolean(Deno.env.get("UNRELATED_SECRET")),
  slug: Deno.env.get("SUPABASE_FUNCTION_SLUG"),
}));
TS
chmod -R a+rX "$tmp"
docker run -d --name "$name" --cap-drop ALL --security-opt no-new-privileges \
  -e VERIFY_JWT=false -e SUPABASE_DB_URL=synthetic-db-only -e SPARK_NATIVE_PASSWORD_CODE_KEY=synthetic-native-only -e SPARK_SCOPED_DB_REQUIRED=true \
  -e SPARK_PASSWORD_DB_URL=synthetic-password-scope -e SPARK_ACCOUNT_DB_URL=synthetic-account-scope -e SPARK_SMS_HANDOFF_DB_URL=synthetic-sms-scope \
  -e SUPABASE_ANON_KEY=synthetic-anon-only -e SUPABASE_SERVICE_ROLE_KEY=synthetic-service-only -e UNRELATED_SECRET=synthetic-unrelated-only \
  -p 127.0.0.1::9000 -v "$tmp:/home/deno/functions:ro" supabase/edge-runtime:v1.82.0 start --main-service /home/deno/functions/main
port="$(docker port "$name" 9000/tcp|cut -d: -f2)"
ready=false
for attempt in $(seq 1 30);do
  if curl --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:$port/password-login" >/dev/null 2>&1;then ready=true;break;fi
  sleep 1
done
if [[ "$ready" != true ]];then docker logs "$name";exit 1;fi
python3 - "$port" <<'PY'
import json,sys,urllib.request,urllib.error
base='http://127.0.0.1:'+sys.argv[1]
def get(path):
    with urllib.request.urlopen(base+path,timeout=10) as res:return json.load(res)
assert get('/password-login')==dict(db=False,passwordDb=True,accountDb=False,smsDb=False,native=True,service=False,unrelated=False,slug='password-login')
assert get('/admin-users')==dict(db=False,passwordDb=False,accountDb=False,smsDb=False,native=False,service=True,unrelated=False,slug='admin-users')
assert get('/spark-health')==dict(anon=True,service=False,unrelated=False,slug='spark-health')
assert get('/csp-report')==dict(anon=True,service=False,unrelated=False,slug='csp-report')
try: urllib.request.urlopen(base+'/unknown-function',timeout=5); raise AssertionError('Unknown function accepted')
except urllib.error.HTTPError as error: assert error.code==404
print('REAL_EDGE_ENV_SCOPE_PASS')
PY
