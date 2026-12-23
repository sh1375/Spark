-- Review against the installed Storage schema before activation. No bucket
-- setting, read policy or user membership is modified. CLI owns transaction.
create table public.chat_upload_receipts (
  path text primary key,
  actor uuid not null,
  created_at timestamptz not null default now(),
  state text not null default 'reserved' check (state in ('reserved','pending','attached','deleting')),
  check (path ~ '^(channels/[0-9a-f-]{36}|[0-9a-f-]{36})/spark-[0-9a-f-]{36}\.[a-z0-9]+$')
);
alter table public.chat_upload_receipts enable row level security;
revoke all on public.chat_upload_receipts from public,anon,authenticated;
grant select,insert,update,delete on public.chat_upload_receipts to service_role;
create index chat_upload_expiry on public.chat_upload_receipts(created_at) where state <> 'attached';

-- Only server-validated uploads have a fresh, unpredictable key. Storage
-- still applies all existing INSERT policies with the caller's own JWT.
create function public.spark_admit_chat_object() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.bucket_id='chat-attachments' then
    update public.chat_upload_receipts set state='pending'
      where path=new.name and actor::text=new.owner_id and state='reserved'
        and created_at > now()-interval '10 minutes';
    if not found then raise insufficient_privilege; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.spark_admit_chat_object() from public;
create trigger spark_admit_chat_object before insert on storage.objects
for each row execute function public.spark_admit_chat_object();
create policy spark_chat_immutable on storage.objects as restrictive for update to anon,authenticated
  using (bucket_id <> 'chat-attachments') with check (bucket_id <> 'chat-attachments');

-- Serialize attachment with cleanup. If the reply is lost after COMMIT,
-- cleanup cannot claim an attached object. Existing forwarded references
-- remain subject to the application's normal RLS.
create function public.spark_link_chat_object() returns trigger
language plpgsql security definer set search_path='' as $$
declare ref text;
begin
  foreach ref in array array[new.file_url,new.voice_url] loop
    if ref is null or ref !~ '/spark-[0-9a-f-]{36}\.[a-z0-9]+$' then continue; end if;
    update public.chat_upload_receipts set state='attached'
      where path=ref and state='pending' and actor=new.sender_id and actor=auth.uid()
        and (case when tg_table_name='channel_messages'
          then split_part(ref,'/',1)='channels' and split_part(ref,'/',2)=to_jsonb(new)->>'channel_id'
          else split_part(ref,'/',1)=actor::text end);
    if not found and not exists(select 1 from public.chat_upload_receipts where path=ref and state='attached')
      then raise insufficient_privilege; end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.spark_link_chat_object() from public;
create trigger spark_link_chat after insert or update of file_url,voice_url on public.chat_messages
for each row execute function public.spark_link_chat_object();
create trigger spark_link_channel after insert or update of file_url,voice_url on public.channel_messages
for each row execute function public.spark_link_chat_object();
