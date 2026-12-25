#!/usr/bin/env bash
# READ-ONLY live schema source; tests only in isolated disposable DB. No user rows,
# actual credential requests, source mounts, external pulls or copied credentials.
set -euo pipefail
[[ $# == 4 || $# == 5 ]] || { echo 'usage: auth_rate_bootstrap.sh SOURCE_DB_CONTAINER DB_IMAGE PASSWORD_SHA256 OTP_SHA256'; exit 64; }
source_db="$1"; img="$2"; pass_sha="$3"; otp_sha="$4"; mode="${5:-independent}"; [[ "$mode" == independent || "$mode" == legacy || "$mode" == migrate ]] || exit 65
[[ "$source_db" =~ ^[A-Za-z0-9_.-]+$ && "$pass_sha" =~ ^[0-9a-f]{64}$ && "$otp_sha" =~ ^[0-9a-f]{64}$ ]] || exit 65
# The configured reviewed source tag must match, even if its local mutable tag
# now points at another image. Pin the actual running image's immutable ID.
[[ "$(docker inspect -f '{{.Config.Image}}' "$source_db")" == supabase/postgres:17.6.1.136 ]] || { echo 'BLOCKED: expected reviewed source tag'; exit 65; }
[[ "$img" == supabase/postgres:17.6.1.136 || "$img" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo 'BLOCKED: expected pinned tag or immutable ID'; exit 65; }
source_id="$(docker inspect -f '{{.Image}}' "$source_db")"
[[ "$source_id" =~ ^sha256:[0-9a-f]{64}$ && "$source_id" == "$(docker image inspect -f '{{.Id}}' "$img")" ]] || { echo 'BLOCKED: source image mismatch'; exit 65; }
img="$source_id"
script_dir="$(cd "$(dirname "$0")" && pwd)"
umask 077
net="spark-asvs-auth-rate-$(openssl rand -hex 6)"; pg="$net-db"
work="$(mktemp -d "/tmp/$net.XXXXXX")"; stage=extract
cleanup(){
 rc=$?
 if (( rc != 0 )); then echo "AUTH_RATE_FAILED_STAGE=$stage EXIT=$rc" >&2; fi
 if [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.fixture"}}' "$pg" 2>/dev/null || true)" == 1 ]]; then
   docker rm -f -v "$pg" >/dev/null 2>&1 || true
 fi
 for vol in "$net-db-data" "$net-db-config"; do
   if [[ "$(docker volume inspect -f '{{index .Labels "spark.asvs.fixture"}}' "$vol" 2>/dev/null || true)" == 1 ]]; then docker volume rm "$vol" >/dev/null 2>&1 || true; fi
 done
 if [[ "$(docker network inspect -f '{{index .Labels "spark.asvs.fixture"}}' "$net" 2>/dev/null || true)" == 1 ]]; then docker network rm "$net" >/dev/null 2>&1 || true; fi
 [[ "$work" != /tmp/"$net".* ]] || rm -rf -- "$work"
 exit "$rc"
}
trap cleanup EXIT
# Source commands are catalog-only read-only transactions; pg_dump never reads
# data rows (schema-only, two explicit tables including dependent ACL/sequence DDL).
docker exec -i "$source_db" psql -X -qAt -U postgres -d postgres -v ON_ERROR_STOP=1 \
 -v password_sha="$pass_sha" -v otp_sha="$otp_sha" < "$script_dir/auth_rate_extract.sql" > "$work/schema.sql"
docker exec "$source_db" pg_dump -U postgres -d postgres --schema-only --no-comments --no-publications --no-subscriptions \
 --table=private.password_login_rate_limit --table=private.phone_otp_login_rate_limit_v2 > "$work/rate-tables.sql"
docker exec -i "$source_db" psql -X -qAt -U postgres -d postgres -v ON_ERROR_STOP=1 < "$script_dir/auth_rate_functions.sql" > "$work/functions.sql"
[[ -s "$work/schema.sql" && -s "$work/rate-tables.sql" && -s "$work/functions.sql" ]] || exit 65
echo AUTH_RATE_SCHEMA_ONLY_EXTRACTED
stage=fixture_start
docker network create --internal --label spark.asvs.fixture=1 "$net" >/dev/null
for v in "$net-db-data" "$net-db-config"; do docker volume create --label spark.asvs.fixture=1 "$v" >/dev/null; done
pw="$(openssl rand -hex 24)"; jwt="$(openssl rand -hex 32)"
docker run --pull=never --label spark.asvs.fixture=1 --network "$net" -d --name "$pg" --network-alias db --memory 2g --shm-size 256m \
 -e POSTGRES_HOST=/var/run/postgresql -e PGPORT=5432 -e POSTGRES_PORT=5432 \
 -e "PGPASSWORD=$pw" -e "POSTGRES_PASSWORD=$pw" -e PGDATABASE=postgres -e POSTGRES_DB=postgres \
 -e "JWT_SECRET=$jwt" -e JWT_EXP=3600 -e PGDATA=/var/lib/postgresql/data \
 -v "$net-db-data:/var/lib/postgresql/data" -v "$net-db-config:/etc/postgresql-custom" \
 "$img" postgres -c config_file=/etc/postgresql/postgresql.conf -c log_min_messages=warning -c wal_level=logical >/dev/null
for i in $(seq 1 90); do
 [[ "$(docker inspect -f '{{.State.Running}}' "$pg")" == true ]] || { echo POSTGRES_EXITED; exit 67; }
 docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null 2>&1 && break
 sleep 2
done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -d postgres >/dev/null
stage=restore
admin=postgres
if [[ "$(docker exec "$pg" psql -U postgres -d postgres -XAt -c "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" != t ]]; then admin=supabase_admin; fi
[[ "$(docker exec "$pg" psql -U "$admin" -d postgres -XAt -c "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" == t ]]
# Restore exact source DDL, no fabricated functions/roles or policy replacements.
for file in schema.sql rate-tables.sql functions.sql; do
 docker exec -i "$pg" psql -X -U "$admin" -d postgres -v ON_ERROR_STOP=1 < "$work/$file" >/dev/null
done
if [[ "$mode" == migrate ]]; then
 stage=legacy_test
 bash "$script_dir/auth_rate_fixture.sh" "$pg" "$pass_sha" "$otp_sha" legacy
 stage=fixture_migration
 # Never run against source. The hash-guarded migration checks native identity/ACL.
 docker exec -i "$pg" psql -X -U "$admin" -d postgres -v ON_ERROR_STOP=1 --single-transaction \
   < "$script_dir/../../supabase/migrations/20261225130000_password_identifier_rate_limit.sql" >/dev/null
 pass_sha="$(docker exec "$pg" psql -X -U "$admin" -d postgres -Atc "SELECT encode(sha256(convert_to(pg_get_functiondef('public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure),'UTF8')),'hex')")"
 [[ "$pass_sha" =~ ^[0-9a-f]{64}$ ]] || exit 65
 echo "AUTH_RATE_MIGRATED_DEFINITION_SHA256=$pass_sha"
 mode=independent
fi
stage=runtime_test
bash "$script_dir/auth_rate_fixture.sh" "$pg" "$pass_sha" "$otp_sha" "$mode"
if [[ "$mode" == legacy ]]; then echo AUTH_RATE_BOOTSTRAP_LEGACY_GAP_CONFIRMED; else echo AUTH_RATE_BOOTSTRAP_PASS; fi
