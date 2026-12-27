#!/usr/bin/env bash
# Restore only into an explicitly marked NEW disposable Test database.
# The fixture DB and native Auth must already exist, with the combined native
# migrations completed. Never run on Mobinet, existing Test stack or live data.
set -euo pipefail
set +x
[[ "$(hostname -s)" == spark-pentest ]] || { echo "REFUSED: wrong host"; exit 65; }
[[ $# == 2 ]] || { echo "Usage: $0 APPROVED_SUBSET_DIRECTORY GENERATED_FIXTURE_DB_CONTAINER"; exit 64; }
bundle="$(realpath -e -- "$1")"
[[ -d "$bundle" && -f "$bundle/pre-data.sql" && -f "$bundle/functions.sql" && -f "$bundle/post-data.sql" && -f "$bundle/metadata.json" && -f "$bundle/schema.toc" ]] || { echo "REFUSED: incomplete bundle"; exit 65; }
for f in pre-data.sql functions.sql post-data.sql metadata.json schema.toc; do [[ -f "$bundle/$f" && ! -L "$bundle/$f" ]] || exit 65; done
if grep -Eq '^[0-9]+; [0-9]+ [0-9]+ (TABLE DATA|MATERIALIZED VIEW DATA|SEQUENCE SET|BLOB|BLOBS|LARGE OBJECT|FOREIGN|USER MAPPING|SERVER|EVENT TRIGGER|SUBSCRIPTION|PUBLICATION)( |$)' "$bundle/schema.toc"; then echo "REFUSED: unsafe archive entry"; exit 65; fi
db="$(docker inspect -f '{{.Id}}' "$2")"
[[ "$(docker inspect -f '{{.Name}}' "$db")" =~ ^/spark-edge-fixture-[0-9a-f]{16}-db$ && "$(docker inspect -f '{{index .Config.Labels "spark.asvs.edge-fixture"}}' "$db")" == 1 ]] || { echo "REFUSED: not generated fixture"; exit 65; }
mapfile -t nets < <(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{println $v.NetworkID}}{{end}}' "$db" | sed '/^$/d')
[[ "${#nets[@]}" == 1 && "$(docker network inspect -f '{{.Internal}}' "${nets[0]}")" == true ]] || { echo "REFUSED: non-isolated network"; exit 65; }
psql() { docker exec -i "$db" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
# Verify native Auth migration and empty application schemas before restoration.
[[ "$(psql -Atc "select to_regclass('auth.spark_password_codes') is not null and to_regclass('auth.sessions') is not null and not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and c.relkind in ('r','p'))")" == t ]] || { echo "REFUSED: nonempty application fixture or native Auth not ready"; exit 65; }
# Fixture-only stock NOLOGIN roles; service_role retains expected BYPASSRLS.
psql >/dev/null <<'SQL'
DO $fixture$ DECLARE r text; BEGIN
 FOREACH r IN ARRAY ARRAY['dashboard_user','supabase_auth_admin','supabase_admin','authenticator','anon','authenticated','service_role','supabase_storage_admin','supabase_functions_admin'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN',r); END IF;
 END LOOP;
END $fixture$;
ALTER ROLE service_role BYPASSRLS;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA IF NOT EXISTS private;
SQL
# Apply table structure first; exact function definitions/owners/ACL second;
# table FK, indexes, policies and triggers last. Any failure stops the fixture.
# Standard pg_dump check_function_bodies=false only permits forward reference
# creation, not runtime bypass. The real runtime test must verify each RPC.
for f in pre-data.sql functions.sql post-data.sql; do
  psql --single-transaction -f - <"$bundle/$f" >/dev/null
done
# No table rows should exist after schema-only restoration; check counts only.
psql -At <<'SQL'
DO $fixture$ DECLARE t record; present boolean; BEGIN
 FOR t IN SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private') AND c.relkind IN ('r','p') LOOP
  EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I LIMIT 1)',t.nspname,t.relname) INTO present;
  IF present THEN RAISE EXCEPTION 'Nonempty application table after schema-only restore'; END IF;
 END LOOP;
END $fixture$;
SQL
echo "TEST_SUBSET_SCHEMA_ONLY_RESTORED; application tables empty; seed synthetic fixture next."
