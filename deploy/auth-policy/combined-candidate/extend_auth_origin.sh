#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
mode="${1:-stage}"
src="$(cd "$(dirname "$0")/../../.." && pwd)"
root=/opt/spark-supabase
fn="$root/volumes/functions"
web=/var/www/spark
ng=/etc/nginx/sites-available/spark-auth-origin
work=/root/spark-auth-all-20261227
test "$(hostname)" = shahrbank
test -d "$fn/main"
test -f "$ng"
test -f "$src/dist/index.html"
test -s "$root/.env"
db(){ docker exec -i supabase-db psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
compose(){ (cd "$root"; docker compose "$@"); }
healthy(){ for i in $(seq 1 50); do [ "$(docker inspect -f '{{.State.Health.Status}}' supabase-edge-functions)" = healthy ] && return; sleep 2; done; return 1; }
mig="$src/supabase/migrations/20261227110000_native_sms_code_handoff.sql"
paths=( _shared/nativeSmsConfig.ts verify-phone-login-otp-v2/nativeSmsCodes.ts verify-phone-login-otp-v2/index.ts request-phone-login-otp-v2/index.ts request-public-registration-otp/index.ts verify-public-registration-otp/index.ts request-phone-password-reset-otp/index.ts verify-phone-password-reset-otp/index.ts complete-phone-password-reset/index.ts )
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
login=block("/login"); proxy=block("/functions/v1/password-login")
new=""
for path in ["/register","/forgot-password"]:
    if "location = "+path+" {" in t: raise RuntimeError("Unexpected existing route")
    new+=login.replace("/login {",path+" {",1)
for path in ["/functions/v1/request-phone-login-otp-v2","/functions/v1/verify-phone-login-otp-v2","/functions/v1/request-public-registration-otp","/functions/v1/verify-public-registration-otp","/functions/v1/request-phone-password-reset-otp","/functions/v1/verify-phone-password-reset-otp","/functions/v1/complete-phone-password-reset","/rest/v1/rpc/get_public_auth_config","/rest/v1/rpc/get_public_login_methods"]:
    if "location = "+path+" {" in t: raise RuntimeError("Unexpected existing route")
    new+=proxy.replace("/functions/v1/password-login",path,1)
if t.count("    location / { return 404; }")!=1: raise RuntimeError("Expected default deny")
t=t.replace("    location / { return 404; }",new+"    location / { return 404; }")
pathlib.Path(sys.argv[2]).write_text(t)
PY
  # Real transaction tests including atomic redemption and role privileges.
  { printf 'begin;\n'; cat "$mig"; cat <<'SQL'
INSERT INTO private.spark_native_sms_codes VALUES (repeat('a',43),repeat('b',43),repeat('c',43),repeat('d',16),repeat('e',64),clock_timestamp()+interval '90 seconds');
DO $$
DECLARE n int;
BEGIN
 DELETE FROM private.spark_native_sms_codes WHERE code_hash=repeat('a',43) AND code_challenge=repeat('x',43);
 GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'wrong proof consumed code'; END IF;
 DELETE FROM private.spark_native_sms_codes WHERE code_hash=repeat('a',43) AND state_hash=repeat('b',43) AND code_challenge=repeat('c',43) AND expires_at>clock_timestamp();
 GET DIAGNOSTICS n=ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'right proof failed'; END IF;
 DELETE FROM private.spark_native_sms_codes WHERE code_hash=repeat('a',43);
 GET DIAGNOSTICS n=ROW_COUNT; IF n<>0 THEN RAISE EXCEPTION 'code replay'; END IF;
 IF has_table_privilege('anon','private.spark_native_sms_codes','SELECT') OR has_table_privilege('authenticated','private.spark_native_sms_codes','SELECT') OR has_table_privilege('service_role','private.spark_native_sms_codes','SELECT') THEN RAISE EXCEPTION 'exposed credentials'; END IF;
END $$;
rollback;
SQL
  } | db -f - >"$work/db-dry-run.log" 2>&1
  grep -q '^ROLLBACK' "$work/db-dry-run.log"
  echo MIGRATION_DRY_RUN_PASS
  git -C "$src" rev-parse HEAD >"$work/source"
  echo AUTH_ALL_STAGE_PASS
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
  echo "AUTH_ALL_ROLLBACK rc=$rc"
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
{ cat "$mig"; printf "\nINSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('20261227110000','native_sms_code_handoff') ON CONFLICT(version) DO NOTHING;\nNOTIFY pgrst,'reload schema';\n"; } | db -1 -f - >"$work/live-migration.log" 2>&1
for p in "${paths[@]}"; do install -m 0644 "$work/functions.next/$p" "$fn/$p"; done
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
anon="$(sed -n 's/^ANON_KEY=//p' "$root/.env")"
test -n "$anon"
for p in request-phone-login-otp-v2 verify-phone-login-otp-v2 request-public-registration-otp verify-public-registration-otp request-phone-password-reset-otp verify-phone-password-reset-otp complete-phone-password-reset; do
  code="$(status "https://auth.shahrmeeting.ir/functions/v1/$p" -X POST -H 'Origin: https://auth.shahrmeeting.ir' -H "apikey: $anon" -H 'Content-Type: application/json' --data '{}')"
  echo "$p empty POST $code"
  [[ "$code" =~ ^(400|403)$ ]]
done
for p in get_public_auth_config get_public_login_methods; do
  test "$(status "https://auth.shahrmeeting.ir/rest/v1/rpc/$p" -X POST -H "apikey: $anon" -H "Authorization: Bearer $anon" -H 'Origin: https://auth.shahrmeeting.ir' -H 'Content-Type: application/json' --data '{}')" = 200
done
trap - ERR
echo AUTH_ALL_DEPLOYED
