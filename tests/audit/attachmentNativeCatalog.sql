-- Read-only schema evidence. No row contents, account IDs, object paths, keys or tokens.
BEGIN READ ONLY;
SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets
 WHERE id IN ('minutes-attachments','task-attachments') ORDER BY id;
SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check
 FROM pg_policies
 WHERE (schemaname='storage' AND tablename='objects')
    OR (schemaname='public' AND tablename IN ('minutes_attachments','task_attachments'))
 ORDER BY schemaname,tablename,policyname;
SELECT n.nspname AS schema_name,p.proname,pg_get_function_identity_arguments(p.oid) AS arguments,
     p.prosecdef AS security_definer,has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_exec,
     has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec
 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname IN ('begin_minutes_attachment_upload','finalize_minutes_attachment',
 'get_minutes_attachment_signed_url','delete_minutes_attachment','get_my_auth_access_state') ORDER BY p.proname;
SELECT table_schema,table_name,column_name,data_type,is_nullable,column_default
 FROM information_schema.columns
 WHERE table_schema='public' AND table_name IN ('minutes','minutes_attachments','tasks','task_attachments')
 ORDER BY table_name,ordinal_position;
ROLLBACK;
