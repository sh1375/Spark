-- Disposable empty test DB only. Minimal Storage and message tables.
create schema storage;
create schema auth;
create role anon;
create role authenticated;
create role service_role;
create function auth.uid() returns uuid language sql as $$select '11111111-1111-4111-8111-111111111111'::uuid$$;
create table storage.objects(bucket_id text,name text,owner_id text);
alter table storage.objects enable row level security;
create table public.chat_messages(sender_id uuid,file_url text,voice_url text);
create table public.channel_messages(sender_id uuid,file_url text,voice_url text,channel_id uuid);
\ir ../../supabase/migrations/20261223220000_chat_attachment_admission.sql
do $$
declare
  actor_id uuid := auth.uid();
  room uuid := '22222222-2222-4222-8222-222222222222';
  key1 text := actor_id||'/spark-'||room||'.png';
  key2 text := 'channels/'||room||'/spark-'||actor_id||'.wav';
begin
  begin
    insert into storage.objects values ('chat-attachments',key1,actor_id);
    raise exception 'unreserved upload accepted';
  exception when insufficient_privilege then null; end;
  insert into public.chat_upload_receipts(path,actor) values (key1,actor_id),(key2,actor_id);
  begin
    insert into storage.objects values ('chat-attachments',key1,room);
    raise exception 'wrong owner accepted';
  exception when insufficient_privilege then null; end;
  insert into storage.objects values ('chat-attachments',key1,actor_id),('chat-attachments',key2,actor_id);
  insert into public.chat_messages values (actor_id,key1,null);
  begin
    insert into public.channel_messages values (actor_id,null,key2,room);
    raise exception 'simulate rollback';
  exception when raise_exception then null; end;
  update public.chat_upload_receipts set state='deleting' where state='pending';
  if not exists(select from public.chat_upload_receipts where path=key1 and state='attached') or
     not exists(select from public.chat_upload_receipts where path=key2 and state='deleting') then
    raise exception 'receipt transition failed';
  end if;
  begin
    insert into public.channel_messages values (actor_id,null,key2,room);
    raise exception 'late reference accepted';
  exception when insufficient_privilege then null; end;
end;
$$;
