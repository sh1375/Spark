-- All new task attachment bytes must pass the authenticated server scanner.
-- Preserve existing permissive membership/SELECT/DELETE policies; restrictive
-- write guards close direct user inserts and replacements only for this bucket.
DO $guard$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id='task-attachments' AND public=false
                  AND file_size_limit=52428800 AND allowed_mime_types IS NOT NULL) THEN
   RAISE EXCEPTION 'BLOCKED: expected private bounded task attachment bucket';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid='storage.objects'::regclass AND relrowsecurity) THEN
   RAISE EXCEPTION 'BLOCKED: storage object RLS disabled';
 END IF;
END $guard$;
CREATE POLICY spark_task_attachment_server_insert ON storage.objects AS RESTRICTIVE
 FOR INSERT TO anon, authenticated WITH CHECK (bucket_id <> 'task-attachments');
CREATE POLICY spark_task_attachment_server_update ON storage.objects AS RESTRICTIVE
 FOR UPDATE TO anon, authenticated USING (bucket_id <> 'task-attachments')
 WITH CHECK (bucket_id <> 'task-attachments');
