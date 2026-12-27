#!/usr/bin/env bash
# Read-only schema extraction from the authorized Spark Test host ONLY.
# It never reads application rows, emits function bodies, or transfers the archive.
set -euo pipefail
set +x
[[ "$(hostname -s)" == spark-pentest ]] || { echo "REFUSED: not spark-pentest"; exit 65; }
[[ $# == 1 && "$1" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ ]] || { echo "Usage: $0 VERIFIED_TEST_DB_CONTAINER"; exit 64; }
source_id="$(docker inspect -f '{{.Id}}' "$1")"
[[ "$(docker inspect -f '{{.State.Running}}' "$source_id")" == true ]] || { echo "REFUSED: DB not running"; exit 65; }
# The caller must pass the independently identified existing Test PostgreSQL
# container. The host guard prevents accidentally targeting Mobinet.
umask 077
work="$(mktemp -d /tmp/spark-schema-fixture.XXXXXXXX)"
chmod 700 "$work"
final=false
trap 'if [[ "$final" != true ]]; then rm -rf -- "$work"; fi' EXIT
docker inspect -f '{{.Image}}' "$source_id" > "$work/source-image-id"
docker exec "$source_id" pg_dump -U postgres -d postgres --schema-only --format=custom --no-comments --no-security-labels > "$work/schema.dump"
docker exec -i "$source_id" pg_restore --list < "$work/schema.dump" > "$work/schema.toc"
# Reject any data, sequence state or large object record.
if grep -Eq '^[0-9]+; [0-9]+ [0-9]+ (TABLE DATA|MATERIALIZED VIEW DATA|SEQUENCE SET|BLOB|BLOBS|BLOB DATA|LARGE OBJECT)( |$)' "$work/schema.toc"; then
  echo "REFUSED: schema archive contains data entry"; exit 65
fi
# Only metadata/hash, not function definitions or account/provider rows.
cat > "$work/canonical-catalog.sql" <<'SQL'
SELECT n.nspname,p.proname,pg_get_function_identity_arguments(p.oid),
       pg_get_userbyid(p.proowner),p.prosecdef,
       encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname IN (
  'get_phone_auth_config','get_public_auth_config','get_public_login_methods',
  'consume_password_login_rate_limit_v1','resolve_phone_password_login_v1',
  'record_auth_failure','authorize_password_gateway_session_v1',
  'register_session_security_state_v2','record_session_connection_service_v1',
  'record_my_login_connection_v1')
ORDER BY 1,2,3;
SQL
docker exec -i "$source_id" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -At < "$work/canonical-catalog.sql" > "$work/canonical-catalog.txt"
[[ "$(cut -d'|' -f2 "$work/canonical-catalog.txt" | sort -u | wc -l)" == 10 ]] || { echo "REFUSED: Test schema missing canonical functions"; exit 65; }
sha256sum "$work/schema.dump" > "$work/schema.sha256"
printf 'TEST_SCHEMA_ONLY_ARCHIVE=%s\nSOURCE_IMAGE_ID=%s\nCATALOG_DEFINITIONS=%s\nARCHIVE_DATA_ENTRIES=0\n' "$work" "$(cat "$work/source-image-id")" "$(wc -l < "$work/canonical-catalog.txt")"
final=true
# Keep the mode-600 files solely on Test for the local disposable restore.
# Do not display or upload schema.dump; delete this directory after acceptance.
