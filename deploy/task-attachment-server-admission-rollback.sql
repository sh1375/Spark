-- Explicit risk-approved operator rollback only; this reopens direct task bytes.
-- Do not remove any existing membership, SELECT, or DELETE policy.
DROP POLICY IF EXISTS spark_task_attachment_server_insert ON storage.objects;
DROP POLICY IF EXISTS spark_task_attachment_server_update ON storage.objects;
DROP POLICY IF EXISTS spark_task_attachment_immutable_metadata ON public.task_attachments;
DROP POLICY IF EXISTS spark_task_attachment_admitted_metadata ON public.task_attachments;
DROP FUNCTION IF EXISTS private.task_attachment_matches_admitted_object(uuid,text,text,text,bigint,uuid);
DROP FUNCTION IF EXISTS public.spark_minutes_attachment_preflight_v1(uuid,uuid,uuid);
