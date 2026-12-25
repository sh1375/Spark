-- V5.2.1: enforce declared upload size and MIME at native Storage, not only UI.
-- Existing files are unchanged. Only reviewed private unconfigured buckets or
-- already-equivalent settings are eligible; custom deployment settings fail closed.
DO $guard$
DECLARE
  min_types constant text[] := ARRAY[
    'application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg','image/png','image/webp','text/plain','application/zip'
  ];
  task_types constant text[] := ARRAY[
    'image/jpeg','image/png','image/gif','image/webp',
    'application/pdf','application/msword','application/vnd.ms-excel','application/vnd.ms-powerpoint',
    'text/csv','application/rtf','application/zip','application/vnd.rar','application/gzip','application/x-tar',
    'application/x-bzip2','application/x-xz','text/plain','application/x-7z-compressed',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.oasis.opendocument.text','application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.presentation'
  ];
  b record;
  expected_size bigint;
  expected_types text[];
BEGIN
  IF (SELECT count(*) FROM storage.buckets WHERE id IN ('minutes-attachments','task-attachments'))<>2 THEN
    RAISE EXCEPTION 'BLOCKED: attachment buckets missing';
  END IF;
  FOR b IN SELECT id, public, file_size_limit, allowed_mime_types FROM storage.buckets
    WHERE id IN ('minutes-attachments','task-attachments') ORDER BY id FOR UPDATE
  LOOP
    IF b.public IS DISTINCT FROM false THEN RAISE EXCEPTION 'BLOCKED: expected private attachment bucket %',b.id; END IF;
    expected_size := CASE WHEN b.id='minutes-attachments' THEN 20971520 ELSE 52428800 END;
    expected_types := CASE WHEN b.id='minutes-attachments' THEN min_types ELSE task_types END;
    IF NOT ((b.file_size_limit IS NULL AND b.allowed_mime_types IS NULL)
        OR (b.file_size_limit IS NOT DISTINCT FROM expected_size AND b.allowed_mime_types IS NOT DISTINCT FROM expected_types)) THEN
      RAISE EXCEPTION 'BLOCKED: attachment bucket % has custom limits, review first',b.id;
    END IF;
    UPDATE storage.buckets SET file_size_limit=expected_size, allowed_mime_types=expected_types WHERE id=b.id;
  END LOOP;
END $guard$;
