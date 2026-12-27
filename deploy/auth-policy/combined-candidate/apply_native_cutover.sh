#!/usr/bin/env bash
# Explicit administrator cutover. Staged candidate only; private local rollback.
set -Eeuo pipefail
umask 077
[[ $# == 5 && "$1" == "--apply" && "$(hostname -s)" == "$2" ]] || exit 64
src="$(realpath "$3")"; stage="$(realpath "$4")"; app="$5"
[[ "$app" =~ ^[a-z0-9.-]+$ && "$stage" == /root/spark-auth-cutover-* && -d "$stage/native-candidate" ]] || exit 65
ah="auth.$app"; c="$stage/native-candidate"; root=/opt/spark-supabase; ng=/etc/nginx/sites-available
fn="$root/volumes/functions"; web=/var/www/spark
image=spark-gotrue:2.200.0-combined-9cd26e6469cd
sql="$src/deploy/auth-policy/mfa-candidate/release/20261226190000_native_mfa_generation_cutover.sql"
gateway="$src/supabase/migrations/20261226190001_native_password_code_gateway.sql"
for f in "$c/frontend.next/index.html" "$c/functions.next/main/index.ts" "$c/compose.next.yml" "$c/env.next" "$sql" "$gateway"; do test -f "$f"; done
exec 8>"$stage/cutover.lock"; flock -n 8
test ! -e "$stage/cutover.started"
(cd "$stage" && sha256sum -c db.sha256 config.sha256)
nginx -t -c "$c/nginx-test.conf"
docker compose --project-directory "$root" --env-file "$c/env.next" -f "$c/compose.next.yml" config --quiet
[[ "$(docker inspect -f '{{.Config.Image}}' supabase-auth)" == "spark-gotrue:2.200.0-policy1" ]]
docker image inspect "$image" >/dev/null
db() { docker exec -i supabase-db psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
compose() { (cd "$root"; docker compose "$@"); }
prev="$stage/previous"
mkdir -m 700 "$prev"
cp -a "$root/docker-compose.yml" "$root/.env" "$prev/"
cp -a "$ng/spark" "$ng/spark-supabase-admin" "$ng/spark-auth-origin" "$prev/"
cp -a /etc/spark/functions-extra.env /etc/spark/realtime-guard.env /etc/spark/manager.conf "$prev/"
sed -n '89,123p' "$sql" | db -1 -f - >/dev/null
# Save exact reviewed function bodies and ACLs only on this server.
db -At >"$prev/prior-definitions.sql" <<'SQL'
SELECT pg_get_functiondef(oid)||';' FROM pg_proc WHERE oid IN (
 'public.spark_session_is_live_v1()'::regprocedure,
 'private.has_active_login_sms_mfa_grant_impl(uuid,uuid)'::regprocedure);
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;', oid::regprocedure)
FROM pg_proc WHERE oid IN ('public.spark_session_is_live_v1()'::regprocedure,'public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text)'::regprocedure);
SELECT format('GRANT %s ON FUNCTION %s TO %s%s;', a.privilege_type,p.oid::regprocedure,
CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
WHERE p.oid IN ('public.spark_session_is_live_v1()'::regprocedure,'public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text)'::regprocedure);
SELECT format('UPDATE public.system_config SET value=%L WHERE section=%L AND key=%L;',value,section,key)
FROM public.system_config WHERE section='security' AND key='phone_login_allowed_origins';
SQL
test -s "$prev/prior-definitions.sql"
docker exec supabase-db pg_dumpall -U postgres --globals-only >"$prev/globals.sql"
sha256sum "$prev/prior-definitions.sql" "$prev/globals.sql" >"$prev/rollback.sha256"
# Restrict every listener in the candidate site files to local probes.
python3 - "$c" <<'PY'
import re,sys
from pathlib import Path
r=Path(sys.argv[1])
for k in ("spark","admin","auth"):
    t=(r/("nginx."+k+".next")).read_text()
    t,n=re.subn(r"(?m)(^\s*listen\s+)([0-9]+)(?=\s|;)",r"\g<1>127.0.0.1:\2",t)
    if n<1 or re.search(r"(?m)^\s*listen\s+(?!127\.0\.0\.1:)",t):
        raise SystemExit("Unexpected listener")
    (r/("nginx."+k+".local")).write_text(t)
PY
sed "s@/etc/nginx/sites-enabled/\*@$c/nginx.*.local@" /etc/nginx/nginx.conf >"$c/nginx-local-test.conf"
nginx -t -c "$c/nginx-local-test.conf"
[[ "$(db -Atc "select count(*) from supabase_migrations.schema_migrations where version in ('20261226190000','20261226190001')")" == 0 ]]
[[ "$(db -Atc "select count(*) from public.system_config where section='security' and key='phone_login_allowed_origins'")" == 1 ]]
healthy() {
    local service="$1" i
    for i in $(seq 1 60); do
        [[ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$service" 2>/dev/null || true)" =~ ^(healthy|running)$ ]] && return 0
        sleep 2
    done
    return 1
}
install_sites() {
    install -m 0644 "$c/nginx.spark.$1" "$ng/spark"
    install -m 0644 "$c/nginx.admin.$1" "$ng/spark-supabase-admin"
    install -m 0644 "$c/nginx.auth.$1" "$ng/spark-auth-origin"
}
opened=0
rollback() {
    local rc=$?
    trap - ERR EXIT INT TERM
    set +e
    echo "CUTOVER_INTERRUPTED rc=$rc"
    systemctl stop nginx
    if ((opened)); then echo "PUBLIC_ISSUANCE_POSSIBLE: ingress closed; retain new issuer"; exit "$rc"; fi
    compose stop functions auth >/dev/null 2>&1
    local ledger gen
    ledger="$(db -Atc "select count(*) from supabase_migrations.schema_migrations where version in ('20261226190000','20261226190001')" 2>/dev/null)" || exit "$rc"
    gen="$(db -Atc "select count(*) from pg_attribute where attrelid='auth.sessions'::regclass and attname='spark_auth_generation' and not attisdropped" 2>/dev/null)" || exit "$rc"
    if [[ "$gen" == 1 ]]; then
        [[ "$(db -Atc 'select count(*) from auth.sessions where spark_auth_generation<>0' 2>/dev/null)" == 0 ]] || { echo "ROLLBACK_REFUSED: generation issued"; exit "$rc"; }
    fi
    if [[ "$ledger" == 2 ]]; then
      {
        cat <<'SQL'
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM auth.sessions WHERE spark_auth_generation<>0)
 OR EXISTS(SELECT 1 FROM public.custom_mfa_grants WHERE spark_auth_generation IS NOT NULL)
 OR EXISTS(SELECT 1 FROM private.spark_sms_mfa_exchange_proofs)
 OR EXISTS(SELECT 1 FROM private.spark_password_code_gateway_context)
 THEN RAISE EXCEPTION 'Generation/codes exist; refuse rollback'; END IF;
END $$;
SQL
        cat "$prev/prior-definitions.sql"
        cat <<'SQL'
DROP FUNCTION public.spark_consume_sms_mfa_exchange_v1(uuid,uuid,uuid,text,bigint,text);
DROP FUNCTION public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text);
DROP TABLE private.spark_sms_mfa_exchange_proofs;
DROP TABLE private.spark_password_code_gateway_context;
ALTER TABLE public.custom_mfa_grants DROP COLUMN spark_auth_generation;
DELETE FROM supabase_migrations.schema_migrations WHERE version IN ('20261226190000','20261226190001');
NOTIFY pgrst,'reload schema';
NOTIFY pgrst,'reload config';
SQL
      } | db -1 -f - >"$stage/rollback-db.log" 2>&1 || { echo "ROLLBACK_REFUSED: targeted transaction failed"; exit "$rc"; }
    elif [[ "$ledger" != 0 ]]; then echo "ROLLBACK_REFUSED: partial ledger"; exit "$rc"; fi
    cp -a "$prev/docker-compose.yml" "$root/docker-compose.yml"
    cp -a "$prev/.env" "$root/.env"
    if [[ -d "$prev/functions" ]]; then
      [[ ! -e "$fn" ]] || mv "$fn" "$stage/functions.failed"
      mv "$prev/functions" "$fn" || exit "$rc"
    fi
    if [[ -d "$prev/frontend" ]]; then
      [[ ! -e "$web" ]] || mv "$web" "$stage/frontend.failed"
      mv "$prev/frontend" "$web" || exit "$rc"
    fi
    cp -a "$prev/spark" "$prev/spark-supabase-admin" "$prev/spark-auth-origin" "$ng/"
    compose up -d --no-deps --pull never auth functions >/dev/null 2>&1 && healthy supabase-auth && healthy supabase-edge-functions && nginx -t && systemctl start nginx || { echo "ROLLBACK_NEEDS_OPERATOR: ingress closed"; exit "$rc"; }
    echo "PRE_ISSUANCE_ROLLBACK_OK"; exit "$rc"
}
echo "MAINTENANCE_START"
touch "$stage/cutover.started"
trap rollback ERR INT TERM EXIT
systemctl stop nginx
compose stop functions auth
install -m 0600 "$c/compose.next.yml" "$root/docker-compose.yml"
install -m 0600 "$c/env.next" "$root/.env"
printf "SPARK_NATIVE_PASSWORD_CODE_ENABLED=true\nSPARK_NATIVE_PASSWORD_CODE_CLIENT=spark-browser\nSPARK_NATIVE_PASSWORD_CODE_REDIRECT=https://%s/auth/callback\nSPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN=https://%s\n" "$app" "$ah" >>"$root/.env"
mv "$fn" "$prev/functions"; cp -a "$c/functions.next" "$fn"
mv "$web" "$prev/frontend"; cp -a "$c/frontend.next" "$web"; chown -R www-data:www-data "$web"; chmod 0755 "$web"
compose up -d --no-deps --pull never auth
healthy supabase-auth
[[ "$(docker inspect -f '{{.Config.Image}}' supabase-auth)" == "$image" ]]
[[ "$(db -Atc 'select count(*) from auth.sessions where spark_auth_generation<>0')" == 0 ]]
echo "NATIVE_AUTH_READY"
{
    printf "SET LOCAL spark.mfa_generation_cutover='approved';\n"
    cat "$sql" "$gateway"
    printf "\nUPDATE public.system_config SET value=value||',https://%s' WHERE section='security' AND key='phone_login_allowed_origins' AND NOT ('https://%s'=ANY(string_to_array(value,',')));\n" "$ah" "$ah"
    printf "SELECT 1/count(*) FROM public.get_phone_auth_config() WHERE 'https://%s'=ANY(allowed_origins);\n" "$ah"
    printf "INSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('20261226190000','native_mfa_generation_cutover'),('20261226190001','native_password_code_gateway');\n"
    printf "NOTIFY pgrst,'reload schema'; NOTIFY pgrst,'reload config';\n"
} | db -1 -f - >"$stage/live-migration.log" 2>&1
echo "COORDINATED_SQL_COMMITTED"
compose up -d --no-deps --pull never functions
healthy supabase-edge-functions
install_sites local
nginx -t
systemctl start nginx
if ss -H -ltn | awk '$4 ~ /:(80|443|8443)$/ && $4 !~ /^127\.0\.0\.1:/ && $4 !~ /^\[::1\]:/ { bad=1 } END { exit bad?0:1 }'; then echo "Unexpected public listener"; false; fi
status() {
    local h="$1" route="$2"; shift 2
    local code
    code="$(curl -sS --noproxy '*' --max-time 25 --resolve "$h:443:127.0.0.1" -o /dev/null -w '%{http_code}' "$@" "https://$h$route")" || return 1
    printf "%s %s => %s\n" "$h" "$route" "$code" >&2
    printf "%s" "$code"
}
[[ "$(status "$app" /)" == 200 ]]
[[ "$(status "$app" /auth/callback)" == 200 ]]
[[ "$(status "$ah" /login)" == 200 ]]
[[ "$(status "$ah" /rest/v1/)" == 404 ]]
for h in "$app" "$ah" "api.$app"; do
    [[ "$(status "$h" /auth/v1/spark/native-password/authorize)" =~ ^(403|404)$ ]]
    [[ "$(status "$h" /auth/v1/oauth/authorize)" =~ ^(403|404)$ ]]
done
[[ "$(status "$ah" /functions/v1/password-login -X OPTIONS -H "Origin: https://$ah" -H 'Access-Control-Request-Method: POST')" == 200 ]]
anon="$(docker exec supabase-edge-functions printenv SUPABASE_ANON_KEY)"
[[ -n "$anon" ]]
[[ "$(status "$app" /functions/v1/password-login -X POST -H "Origin: https://$app" -H "apikey: $anon" -H 'Content-Type: application/json' --data '{}')" =~ ^(400|403)$ ]]
[[ "$(db -Atc 'select count(*) from auth.sessions where spark_auth_generation<>0')" == 0 ]]
python3 "$src/deploy/realtime-guard/route.py" --check
echo "LOCAL_ONLY_INGRESS_SMOKE_PASS"
systemctl stop nginx
install_sites next
nginx -t
opened=1
systemctl start nginx
[[ "$(status "$app" /)" == 200 ]]
[[ "$(status "$ah" /login)" == 200 ]]
echo "PUBLIC_CUTOVER_OK"
touch "$stage/cutover.complete"
trap - ERR EXIT INT TERM
exit 0
