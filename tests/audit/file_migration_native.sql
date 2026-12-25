\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout='60s';
SET LOCAL lock_timeout='3s';
CREATE TEMP TABLE baseline_policies AS
 SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check
 FROM pg_policies WHERE (schemaname='storage' AND tablename IN('objects','buckets')) OR
 (schemaname='public' AND tablename='task_attachments');
DO $baseline$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM baseline_policies WHERE policyname='Task members can upload task attachment objects' AND schemaname='storage' AND tablename='objects')
 OR NOT EXISTS(SELECT 1 FROM baseline_policies WHERE policyname='Task members can insert attachment metadata' AND schemaname='public' AND tablename='task_attachments') THEN
   RAISE EXCEPTION 'BLOCKED: source lacks reviewed task member policies';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role' AND rolbypassrls) THEN
   RAISE EXCEPTION 'BLOCKED: service_role must use native RLS bypass';
 END IF;
END $baseline$;
\i /tmp/20261225140000_attachment_bucket_limits.sql
\i /tmp/20261225150000_task_attachment_server_admission.sql
\i /tmp/20261225150002_portal_raster_admission.sql
DO $accept$
DECLARE
 r record;
 f regprocedure;
 min_types text[]:=ARRAY[
    'application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg','image/png','image/webp','text/plain','application/zip'];
 task_types text[]:=ARRAY[
    'image/jpeg','image/png','image/gif','image/webp',
    'application/pdf','application/msword','application/vnd.ms-excel','application/vnd.ms-powerpoint',
    'text/csv','application/rtf','application/zip','application/vnd.rar','application/gzip','application/x-tar',
    'application/x-bzip2','application/x-xz','text/plain','application/x-7z-compressed',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.oasis.opendocument.text','application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.presentation'];
BEGIN
 IF NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='minutes-attachments' AND public=false AND file_size_limit=20971520 AND allowed_mime_types=min_types)
 OR NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='task-attachments' AND public=false AND file_size_limit=52428800 AND allowed_mime_types=task_types)
 OR NOT EXISTS(SELECT 1 FROM storage.buckets WHERE id='portal-assets' AND public=true AND file_size_limit=2097152 AND allowed_mime_types=ARRAY['image/png','image/webp']) THEN
   RAISE EXCEPTION 'FAIL: exact bucket metadata mismatch';
 END IF;
 IF EXISTS(SELECT * FROM baseline_policies EXCEPT
   SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies) THEN
   RAISE EXCEPTION 'FAIL: previously reviewed policy altered';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_class WHERE oid IN ('storage.objects'::regclass,'public.task_attachments'::regclass) AND NOT relrowsecurity) THEN
   RAISE EXCEPTION 'FAIL: native RLS disabled';
 END IF;
 FOR r IN SELECT * FROM (VALUES
 ('storage','objects','spark_task_attachment_server_insert','INSERT','task-attachments'),
 ('storage','objects','spark_task_attachment_server_update','UPDATE','task-attachments'),
 ('storage','objects','spark_portal_raster_server_insert','INSERT','portal-assets'),
 ('storage','objects','spark_portal_raster_server_update','UPDATE','portal-assets'),
 ('public','task_attachments','spark_task_attachment_admitted_metadata','INSERT','task_attachment_matches_admitted_object'),
 ('public','task_attachments','spark_task_attachment_immutable_metadata','UPDATE','false')
 ) v(schema_name,table_name,policy_name,operation,marker)
 LOOP
   IF NOT EXISTS(SELECT 1 FROM pg_policies p WHERE p.schemaname=r.schema_name AND p.tablename=r.table_name
       AND p.policyname=r.policy_name AND p.cmd=r.operation AND p.permissive='RESTRICTIVE'
       AND p.roles @> ARRAY['authenticated']::name[]
       AND (r.schema_name<>'storage' OR p.roles @> ARRAY['anon']::name[])
       AND strpos(coalesce(p.with_check,''),r.marker)>0
       AND (r.operation<>'UPDATE' OR strpos(coalesce(p.qual,''),r.marker)>0)) THEN
     RAISE EXCEPTION 'FAIL: restrictive policy mismatch %',r.policy_name;
   END IF;
 END LOOP;
 FOR f IN VALUES
 ('private.task_attachment_matches_admitted_object(uuid,text,text,text,bigint,uuid)'::regprocedure),
 ('public.spark_minutes_attachment_preflight_v1(uuid,uuid,uuid)'::regprocedure)
 LOOP
   IF NOT EXISTS(SELECT 1 FROM pg_proc WHERE oid=f AND prosecdef AND provolatile='s'
       AND prorettype='boolean'::regtype AND EXISTS(SELECT 1 FROM unnest(proconfig) x WHERE x IN ('search_path=""','search_path='))) THEN
     RAISE EXCEPTION 'FAIL: helper security attributes mismatch %',f;
   END IF;
   IF has_function_privilege('anon',f,'EXECUTE') OR NOT has_function_privilege('authenticated',f,'EXECUTE')
    OR EXISTS(SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
       WHERE p.oid=f AND a.grantee=0 AND a.privilege_type='EXECUTE') THEN
     RAISE EXCEPTION 'FAIL: helper ACL mismatch %',f;
   END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM auth.users) OR EXISTS(SELECT 1 FROM storage.objects) THEN
   RAISE EXCEPTION 'FAIL: fixture gained account/object rows';
 END IF;
END $accept$;
\echo FILE_DDL_BUCKET_POLICY_FUNCTION_ACL_PASS
ROLLBACK;
DO $rollback$
BEGIN
 IF EXISTS(SELECT 1 FROM storage.buckets WHERE id='portal-assets')
 OR (SELECT count(*) FROM storage.buckets WHERE id IN ('minutes-attachments','task-attachments')
   AND public=false AND file_size_limit IS NULL AND allowed_mime_types IS NULL)<>2
 OR to_regprocedure('private.task_attachment_matches_admitted_object(uuid,text,text,text,bigint,uuid)') IS NOT NULL
 OR to_regprocedure('public.spark_minutes_attachment_preflight_v1(uuid,uuid,uuid)') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_policies WHERE policyname IN(
 'spark_task_attachment_server_insert','spark_task_attachment_server_update',
 'spark_portal_raster_server_insert','spark_portal_raster_server_update',
 'spark_task_attachment_admitted_metadata','spark_task_attachment_immutable_metadata')) THEN
   RAISE EXCEPTION 'FAIL: migration rollback incomplete';
 END IF;
END $rollback$;
\echo FILE_DDL_TRANSACTION_ROLLBACK_PASS
