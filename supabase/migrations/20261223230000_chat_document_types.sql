alter table public.chat_messages add column if not exists file_size bigint;
alter table public.channel_messages add column if not exists file_size bigint;

-- Owner-approved types only. Do not silently relax an existing smaller limit.
do $$
begin
  if (select count(*) from pg_trigger where tgenabled in ('O','A')
    and (tgrelid,tgname) in (
      ('storage.objects'::regclass,'spark_admit_chat_object'),
      ('public.chat_messages'::regclass,'spark_link_chat'),
      ('public.channel_messages'::regclass,'spark_link_channel')
    )) <> 3 or not exists (
      select 1 from pg_policy where polrelid='storage.objects'::regclass
        and polname='spark_chat_immutable' and not polpermissive
    ) or not (select relrowsecurity from pg_class where oid='storage.objects'::regclass)
  then raise exception 'Chat admission triggers and Storage RLS required'; end if;
  update storage.buckets set allowed_mime_types=array[
    'application/gzip',
    'application/msword',
    'application/pdf',
    'application/rtf',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    'application/vnd.oasis.opendocument.presentation',
    'application/vnd.oasis.opendocument.spreadsheet',
    'application/vnd.oasis.opendocument.text',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.rar',
    'application/x-7z-compressed',
    'application/x-bzip2',
    'application/x-tar',
    'application/x-xz',
    'application/zip',
    'image/gif',
    'image/jpeg',
    'image/png',
    'image/webp',
    'text/csv',
    'text/plain'
  ], file_size_limit=least(coalesce(file_size_limit,52428800),52428800)
  where id='chat-attachments' and public=false;
  if not found then raise exception 'Private chat bucket required'; end if;
end;
$$;
