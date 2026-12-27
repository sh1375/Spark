#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
mode="${1:-stage}"
src="$(cd "$(dirname "$0")/../../.." && pwd)"
root=/opt/spark-supabase
fn="$root/volumes/functions"
web=/var/www/spark
ng=/etc/nginx/sites-available/spark-auth-origin
work=/root/spark-account-flow-20261227
test "$(hostname)" = shahrbank
test -d "$fn/main"
test -f "$ng"
test -f "$src/dist/index.html"
test -s "$root/.env"
db(){ docker exec -i supabase-db psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
compose(){ (cd "$root"; docker compose "$@"); }
healthy(){ for i in $(seq 1 50); do [ "$(docker inspect -f '{{.State.Health.Status}}' supabase-edge-functions)" = healthy ] && return; sleep 2; done; return 1; }
mig="$src/supabase/migrations/20261227123000_native_account_flow_grants.sql"
paths=( _shared/nativeAccountFlow.ts native-account-flow/index.ts request-public-registration-otp/index.ts verify-public-registration-otp/index.ts request-phone-password-reset-otp/index.ts verify-phone-password-reset-otp/index.ts complete-phone-password-reset/index.ts unified-recovery/index.ts )
if [ "$mode" = stage ]; then
  test ! -e "$work"
  mkdir -p "$work/previous" "$work/functions.next"
  cp -a "$ng" "$work/previous/nginx"
  cp -a "$src/dist" "$work/frontend.next"
  cp -an "$web/assets/." "$work/frontend.next/assets/"
  key="$(sed -n 's/^SPARK_NATIVE_PASSWORD_CODE_KEY=//p' "$root/.env")"
  test -n "$key"
  ! grep -rFq "$key" "$work/frontend.next"
  unset key
  for p in "${paths[@]}"; do
    mkdir -p "$work/previous/$(dirname "$p")" "$work/functions.next/$(dirname "$p")"
    if [ -f "$fn/$p" ]; then cp -a "$fn/$p" "$work/previous/$p"; fi
    cp -a "$src/supabase/functions/$p" "$work/functions.next/$p"
  done
  python3 - "$ng" "$work/nginx.next" <<'PY'
import re,sys,pathlib
p=pathlib.Path(sys.argv[1]); t=p.read_text()
def block(path):
    m=re.findall(r"(?m)^    location = "+re.escape(path)+r" \{\n[\s\S]*?^    \}\n",t)
    if len(m)!=1: raise RuntimeError("Expected one exact route: "+path)
    return m[0]
proxy=block("/functions/v1/password-login")
path="/functions/v1/native-account-flow"
if "location = "+path+" {" in t: raise RuntimeError("Unexpected existing route")
new=proxy.replace("/functions/v1/password-login",path,1)
if t.count("    location / { return 404; }")!=1: raise RuntimeError("Expected default deny")
t=t.replace("    location / { return 404; }",new+"    location / { return 404; }")
pathlib.Path(sys.argv[2]).write_text(t)
PY
  # Real transaction tests including atomic redemption and role privileges.
  { printf 'begin;\n'; cat "$mig"; cat <<'SQL'
INSERT INTO private.spark_account_flows(grant_hash,kind,grant_expires_at) VALUES (repeat('a',43),'register',clock_timestamp()+interval '90 seconds');
DO $$
DECLARE n int;
BEGIN
 UPDATE private.spark_account_flows SET flow_hash=repeat('b',43),stage='ready' WHERE grant_hash=repeat('a',43) AND kind='reset' AND stage='start';
 GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'cross operation'; END IF;
 UPDATE private.spark_account_flows SET flow_hash=repeat('b',43),stage='ready' WHERE grant_hash=repeat('a',43) AND kind='register' AND stage='start' AND grant_expires_at>clock_timestamp();
 GET DIAGNOSTICS n=ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'redeem failed'; END IF;
 UPDATE private.spark_account_flows SET flow_hash=repeat('c',43) WHERE grant_hash=repeat('a',43) AND stage='start';
 GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'replay'; END IF;
 IF has_table_privilege('anon','private.spark_account_flows','SELECT') OR has_table_privilege('authenticated','private.spark_account_flows','SELECT') OR has_table_privilege('service_role','private.spark_account_flows','SELECT') THEN RAISE EXCEPTION 'exposed credentials'; END IF;
END $$;
rollback;
SQL
  } | db -f - >"$work/db-dry-run.log" 2>&1
  grep -q '^ROLLBACK' "$work/db-dry-run.log"
  echo MIGRATION_DRY_RUN_PASS
  git -C "$src" rev-parse HEAD >"$work/source"
  echo ACCOUNT_FLOW_STAGE_PASS
  exit
fi
test "$mode" = apply
test "$(git -C "$src" rev-parse HEAD)" = "$(cat "$work/source")"
test -f "$work/frontend.next/index.html"
test -f "$work/nginx.next"
test ! -e "$work/frontend.previous"
cmp "$ng" "$work/previous/nginx"
for p in "${paths[@]}"; do if [ -f "$work/previous/$p" ]; then cmp "$fn/$p" "$work/previous/$p"; else test ! -e "$fn/$p"; fi; done
rollback(){
  rc=$?
  trap - ERR
  echo "ACCOUNT_FLOW_ROLLBACK rc=$rc"
  cp -a "$work/previous/nginx" "$ng"
  nginx -t && systemctl reload nginx
  for p in "${paths[@]}"; do
    if [ -f "$work/previous/$p" ]; then cp -a "$work/previous/$p" "$fn/$p"; else rm -f -- "$fn/$p"; fi
  done
  docker restart supabase-edge-functions >/dev/null && healthy || echo EDGE_RESTORE_NEEDS_ATTENTION
  if [ -d "$work/frontend.previous" ]; then
    mv "$web" "$work/frontend.failed"
    mv "$work/frontend.previous" "$web"
  fi
  # Additive table and migration ledger retained; no alteration to user records.
  exit "$rc"
}
trap rollback ERR
{ cat "$mig"; printf "\nINSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('20261227123000','native_account_flow_grants') ON CONFLICT(version) DO NOTHING;\nNOTIFY pgrst,'reload schema';\n"; } | db -1 -f - >"$work/live-migration.log" 2>&1
for p in "${paths[@]}"; do mkdir -p "$fn/$(dirname "$p")"; install -m 0644 "$work/functions.next/$p" "$fn/$p"; done
docker restart supabase-edge-functions >/dev/null
healthy
install -m 0644 "$work/nginx.next" "$ng"
nginx -t
systemctl reload nginx
mv "$web" "$work/frontend.previous"
mv "$work/frontend.next" "$web"
chown -R www-data:www-data "$web"
chmod 0755 "$web"
status(){ curl --max-time 25 -sS -o /dev/null -w '%{http_code}' "$@"; }
for p in login register forgot-password; do test "$(status "https://auth.shahrmeeting.ir/$p")" = 200; done
test "$(status 'https://auth.shahrmeeting.ir/rest/v1/profiles')" = 404
test "$(status 'https://shahrmeeting.ir/healthcheck')" = 200
# Real HTTPS grant acceptance, no account, SMS or password changes.
export TEST_ANON="$(sed -n 's/^ANON_KEY=//p' "$root/.env")"
test -n "$TEST_ANON"
python3 - <<'PY'
import os,json,urllib.request,urllib.error
A="https://shahrmeeting.ir"; H="https://auth.shahrmeeting.ir"
def post(host,slug,body,token=None):
    headers={"Origin":host,"Content-Type":"application/json","apikey":os.environ["TEST_ANON"]}
    if token: headers["X-Spark-Account-Flow"]=token
    req=urllib.request.Request(host+"/functions/v1/"+slug,data=json.dumps(body).encode(),headers=headers,method="POST")
    try:
        with urllib.request.urlopen(req,timeout=25) as r: return r.status,json.loads(r.read())
    except urllib.error.HTTPError as e:
        try: return e.code,json.loads(e.read())
        except: return e.code,{}
def check(status,expected,label):
    if status!=expected: raise RuntimeError(label+": HTTP "+str(status))
for name in ["request-public-registration-otp","verify-public-registration-otp","request-phone-password-reset-otp","verify-phone-password-reset-otp","complete-phone-password-reset"]:
    check(post(H,name,{})[0],403,"no grant "+name)
check(post(A,"unified-recovery",{})[0],403,"direct recovery denied")
for kind,slug in [("register","request-public-registration-otp"),("reset","request-phone-password-reset-otp")]:
    st,data=post(A,"native-account-flow",{"operation":"start","kind":kind})
    check(st,200,"start "+kind)
    grant=data["grant"]
    other="reset" if kind=="register" else "register"
    check(post(H,"native-account-flow",{"operation":"redeem","kind":other,"grant":grant})[0],403,"wrong kind")
    st,data=post(H,"native-account-flow",{"operation":"redeem","kind":kind,"grant":grant})
    check(st,200,"redeem "+kind)
    token=data["token"]
    check(post(H,"native-account-flow",{"operation":"redeem","kind":kind,"grant":grant})[0],403,"replay")
    cross="request-phone-password-reset-otp" if kind=="register" else "request-public-registration-otp"
    check(post(H,cross,{},token)[0],403,"cross-flow token")
    for i in range(4): check(post(H,slug,{},token)[0],400,"valid grant invalid empty input")
    check(post(H,slug,{},token)[0],403,"flow attempt cap")
    print(kind+": start, redeem, replay, operation binding, empty validation and attempt limit PASS")
print("ACCOUNT_FLOW_HTTP_PASS")
PY
unset TEST_ANON
trap - ERR
echo ACCOUNT_FLOW_DEPLOYED
