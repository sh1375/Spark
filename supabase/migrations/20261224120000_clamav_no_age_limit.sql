-- Preserve the admission and message guards. Historical CVD timestamps remain valid.
begin;
create or replace function public.spark_admit_chat_object() returns trigger
language plpgsql security definer set search_path='' as $$
declare r public.chat_upload_receipts;
begin
 if new.bucket_id<>'chat-attachments' then return new; end if;
 select * into strict r from public.chat_upload_receipts where path=new.name and state='reserved' for update;
 if auth.role() is distinct from 'service_role' or r.revision is distinct from public.spark_attachment_check(r.actor,r.destination,r.scope,r.kind,r.bytes,true)
 or (r.verdict->>'status') is distinct from 'clean' or r.digest is null or r.verdict->>'sha256' is distinct from r.digest
 or not coalesce((r.verdict->>'timestamp')::bigint between 1 and extract(epoch from clock_timestamp()),false)
 or not coalesce((r.verdict->>'main')::bigint>0 and (r.verdict->>'bytecode')::bigint>0,false)
 or r.verdict->>'engine' is distinct from 'ClamAV 1.4.7' or not coalesce((r.verdict->>'daily')::bigint>0,false)
 or not exists(select from public.spark_attachment_jobs j where j.id=r.job and j.actor=r.actor and j.revision=r.revision and j.kind=r.kind
 and j.encrypted=(r.verdict->>'encrypted')::boolean and j.scope=r.scope and ((not j.encrypted and j.bytes=r.bytes) or (j.encrypted and j.bytes between r.bytes+2 and r.bytes+256)) and j.destination=r.destination and j.status='pending' and j.started>clock_timestamp()-interval '120 seconds')
 then raise insufficient_privilege; end if;
 update public.chat_upload_receipts set state='pending' where path=r.path;
 return new;
end $$;

create or replace function public.spark_link_chat_object() returns trigger
language plpgsql security definer set search_path='' as $$
declare r public.chat_upload_receipts; d uuid; direct boolean:=tg_table_name='chat_messages';
begin
 if new.file_url is null and new.voice_url is null then return new; end if;
 d:=coalesce(to_jsonb(new)->>'conversation_id',to_jsonb(new)->>'channel_id')::uuid;
 if tg_op='UPDATE' and new.file_url is not distinct from old.file_url and new.voice_url is not distinct from old.voice_url
 and new.sender_id is not distinct from old.sender_id and new.id=old.id
 and d=coalesce(to_jsonb(old)->>'conversation_id',to_jsonb(old)->>'channel_id')::uuid
 and new.file_name is not distinct from old.file_name and new.file_type is not distinct from old.file_type
 and new.file_size is not distinct from old.file_size then return new; end if;
 if new.voice_url is not null or auth.uid() is distinct from new.sender_id then raise insufficient_privilege; end if;
 select * into strict r from public.chat_upload_receipts where path=new.file_url and state='pending' and actor=auth.uid()
 and destination=d and (scope='direct')=direct and created_at>clock_timestamp()-interval '10 minutes' for update;
 if r.revision is distinct from public.spark_attachment_check(r.actor,d,r.scope,r.kind,r.bytes,true)
 or not coalesce((r.verdict->>'timestamp')::bigint between 1 and extract(epoch from clock_timestamp()),false)
 or r.verdict->>'status' is distinct from 'clean' or r.digest is null
 or new.file_size is distinct from r.bytes or new.file_name is null or length(new.file_name)>255
 or new.file_name ~ '[[:cntrl:]/\\]' or lower(substring(new.file_name from '[^.]+$')) is distinct from substring(r.path from '[^.]+$')
 and not (r.path like '%.tgz' and lower(new.file_name) like '%.tar.gz')
 then raise insufficient_privilege; end if;
 update public.chat_upload_receipts set state='attached',linked_message=new.id where path=r.path;
 return new;
end $$;
commit;
