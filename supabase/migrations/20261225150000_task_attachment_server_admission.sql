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

-- A direct metadata caller must not relabel or point at a different task's file.
-- The exact new server-generated filename format distinguishes new admission
-- objects from legacy paths; the object metadata is service-owned after cutover.
CREATE FUNCTION private.task_attachment_matches_admitted_object(
 p_task uuid,p_path text,p_name text,p_mime text,p_size bigint,p_actor uuid
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $body$
 SELECT COALESCE(
   p_actor=auth.uid() AND p_size BETWEEN 1 AND 52428800
   AND p_mime IS NOT NULL AND p_name IS NOT NULL
   AND octet_length(p_name) BETWEEN 1 AND 255 AND strpos(p_name,'/')=0 AND strpos(p_name,chr(92))=0
   AND p_name !~ '[[:cntrl:]]'
   AND split_part(p_path,'/',1)=p_actor::text
   AND split_part(p_path,'/',2)=p_task::text
   AND array_length(string_to_array(p_path,'/'),1)=3
   AND split_part(p_path,'/',3) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.][a-z0-9]+([.][a-z0-9]+)?$'
   AND substring(split_part(p_path,'/',3) from 38)=CASE WHEN lower(p_name) LIKE '%.tar.gz' THEN 'tar.gz'
       ELSE lower(substring(p_name from '[.]([^.]+)$')) END
   AND EXISTS(SELECT 1 FROM storage.objects o
     WHERE o.bucket_id='task-attachments' AND o.name=p_path
       AND o.metadata->>'mimetype'=p_mime AND o.metadata->>'size'=p_size::text),
 false)
$body$;
REVOKE ALL ON FUNCTION private.task_attachment_matches_admitted_object(uuid,text,text,text,bigint,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.task_attachment_matches_admitted_object(uuid,text,text,text,bigint,uuid) TO authenticated;
CREATE POLICY spark_task_attachment_admitted_metadata ON public.task_attachments AS RESTRICTIVE
 FOR INSERT TO authenticated WITH CHECK (
   private.task_attachment_matches_admitted_object(task_id,file_path,file_name,mime_type,file_size,uploaded_by)
 );
-- No UI workflow changes attachment metadata after admission (only read/delete).
-- Make these identity/format facts immutable to authenticated users.
CREATE POLICY spark_task_attachment_immutable_metadata ON public.task_attachments AS RESTRICTIVE
 FOR UPDATE TO authenticated USING (false) WITH CHECK (false);

-- Read-only preflight mirrors the reviewed private minutes begin RPC's exact
-- membership/target/published conditions, without creating a pending row merely
-- to decide whether the caller is allowed to consume scanner resources.
CREATE FUNCTION public.spark_minutes_attachment_preflight_v1(
 p_minute_id uuid,p_agenda_result_id uuid,p_decision_id uuid
) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $body$
 SELECT COALESCE(
   auth.uid() IS NOT NULL
   AND private.is_current_session_fully_authorized()
   AND public.spark_session_is_live_v1()
   AND public._user_can_manage_minute_content(p_minute_id)
   AND public._minutes_attachment_target_ok(p_minute_id,p_agenda_result_id,p_decision_id)
   AND EXISTS(SELECT 1 FROM public.minutes m WHERE m.id=p_minute_id
     AND (m.status IS DISTINCT FROM 'published' OR public.is_current_user_admin()
       OR m.secretary_user_id=auth.uid() OR m.chair_user_id=auth.uid())),
 false)
$body$;
REVOKE ALL ON FUNCTION public.spark_minutes_attachment_preflight_v1(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spark_minutes_attachment_preflight_v1(uuid,uuid,uuid) TO authenticated;
