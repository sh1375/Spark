#!/usr/bin/env bash
# Authorized DBA only: schema/policy definitions, no user table rows or role credentials.
set -euo pipefail
[[ $# == 3 ]] || { echo "Usage: bash $0 LIVE_DB_CONTAINER_ID DATABASE EXISTING_PRIVATE_DIRECTORY"; exit 64; }
db="$1"; name="$2"; out="$(realpath -e "$3")"
[[ "$db" =~ ^[0-9a-f]{12,64}$ && "$name" =~ ^[a-zA-Z0-9_]+$ && -d "$out" && "$(stat -c %a "$out")" == 700 ]] || exit 65
[[ ! -e "$out/app-schema.dump" && ! -e "$out/native-policies.sql" && ! -e "$out/extensions.sql" ]] || exit 65
umask 077
# Read-only metadata; pg_dump itself starts a read-only transaction. No globals/roles dump, no auth/user/object rows.
docker exec "$db" pg_dump -U postgres -d "$name" --format=custom --schema-only --schema=public --schema=private --no-comments --no-security-labels >"$out/app-schema.dump"
# Extension names/schemas only, never extension table contents.
docker exec -i "$db" psql -U postgres -d "$name" -XAt -v ON_ERROR_STOP=1 >"$out/extensions.sql" <<'SQL'
SELECT format('DO $ext$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname=%L) THEN %s EXECUTE %L; END IF; END $ext$;',
 e.extname,
 CASE WHEN n.nspname='information_schema' OR n.nspname LIKE 'pg_%' THEN ''
      ELSE format('EXECUTE %L;',format('CREATE SCHEMA IF NOT EXISTS %I',n.nspname)) END,
 format('CREATE EXTENSION %I WITH SCHEMA %I VERSION %L',e.extname,n.nspname,e.extversion))
 FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
 WHERE e.extname<>'plpgsql' ORDER BY e.extname;
SQL
# Restore app-specific policies and triggers on existing native schemas, never the native migration tables themselves.
docker exec -i "$db" psql -U postgres -d "$name" -XAt -v ON_ERROR_STOP=1 >"$out/native-policies.sql" <<'SQL'
BEGIN READ ONLY;
SELECT format('DROP POLICY IF EXISTS %I ON %I.%I;',policyname,schemaname,tablename)
 FROM pg_policies WHERE (schemaname='storage' AND tablename IN('objects','buckets')) OR (schemaname='realtime' AND tablename='messages');
SELECT format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s%s%s;',
 policyname,schemaname,tablename,permissive,cmd,
 (SELECT string_agg(CASE WHEN r='public' THEN 'PUBLIC' ELSE quote_ident(r) END, ',') FROM unnest(roles) AS r),
 CASE WHEN qual IS NULL THEN '' ELSE ' USING ('||qual||')' END,
 CASE WHEN with_check IS NULL THEN '' ELSE ' WITH CHECK ('||with_check||')' END)
 FROM pg_policies WHERE (schemaname='storage' AND tablename IN('objects','buckets')) OR (schemaname='realtime' AND tablename='messages') ORDER BY tablename,policyname;
SELECT format('DROP TRIGGER IF EXISTS %I ON %I.%I;',t.tgname,n.nspname,c.relname)||chr(10)||pg_get_triggerdef(t.oid,true)||';'
 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace
 WHERE NOT t.tgisinternal AND n.nspname IN('auth','storage','realtime') AND pn.nspname IN('public','private');
-- Bucket definitions are configuration, not stored objects/records. Never export storage.objects.
SELECT format('INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types) VALUES(%L,%L,%L,%L,%L) ON CONFLICT(id) DO UPDATE SET public=excluded.public,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;',
 id,name,public,file_size_limit,allowed_mime_types)
 FROM storage.buckets WHERE id IN('minutes-attachments','task-attachments') ORDER BY id;
ROLLBACK;
SQL
# psql -At may include transaction command status; remove only known status lines.
sed -i '/^BEGIN$/d;/^ROLLBACK$/d' "$out/native-policies.sql"
[[ $(grep -c '^INSERT INTO storage.buckets' "$out/native-policies.sql") == 2 ]] || { echo "Expected two bucket definitions"; exit 66; }
# No copies of live user rows, credentials, or object bytes. Keep DDL root-private, inspect locally.
sha256sum "$out/app-schema.dump" "$out/native-policies.sql" "$out/extensions.sql" >"$out/schema.sha256"
echo SCHEMA_ONLY_EXTRACTED
