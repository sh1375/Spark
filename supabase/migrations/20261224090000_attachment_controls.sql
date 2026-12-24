begin;
create table public.spark_attachment_policy (
 singleton boolean primary key default true check(singleton),
 revision bigint not null default 1,
 enabled boolean not null default false, stopped boolean not null default true,
 direct boolean not null default true, groups boolean not null default true, channels boolean not null default true,
 images boolean not null default true, documents boolean not null default true, archives boolean not null default false,
 max_mib integer not null default 50 check(max_mib between 1 and 50),
 user_mib integer not null default 250 check(user_mib between 1 and 10240),
 ip_mib integer not null default 1024 check(ip_mib between 1 and 102400),
 user_rate integer not null default 10 check(user_rate between 1 and 120),
 ip_rate integer not null default 60 check(ip_rate between 1 and 1200)
);
insert into public.spark_attachment_policy default values;
create table public.spark_encrypted_senders(user_id uuid primary key);
alter table public.spark_encrypted_senders enable row level security;
revoke all on public.spark_encrypted_senders from public,anon,authenticated;
create table public.spark_attachment_audit (
 id bigint generated always as identity primary key, actor uuid not null, changed_at timestamptz not null default clock_timestamp(),
 reason text not null check(length(btrim(reason)) between 3 and 500), previous jsonb not null, updated jsonb not null
);
create table public.spark_attachment_jobs(
 id uuid primary key, actor uuid not null, ip inet not null, destination uuid not null, scope text not null, kind text not null,
 encrypted boolean not null default false, bytes bigint not null, revision bigint not null, started timestamptz not null default clock_timestamp(),
 status text not null default 'pending' check(status in ('pending','clean','rejected','unavailable','expired'))
);
create index spark_jobs_age on public.spark_attachment_jobs(started);
alter table public.spark_attachment_policy enable row level security;
alter table public.spark_attachment_audit enable row level security;
alter table public.spark_attachment_jobs enable row level security;
revoke all on public.spark_attachment_policy,public.spark_attachment_audit,public.spark_attachment_jobs from public,anon,authenticated;
grant select on public.spark_attachment_policy,public.spark_attachment_audit to service_role;
grant select,update on public.spark_attachment_jobs to service_role;

alter table public.chat_upload_receipts
 add column job uuid unique,
 add column destination uuid,
 add column scope text, add column kind text, add column revision bigint,
 add column bytes bigint, add column mime text,
 add column digest text check(digest ~ '^[0-9a-f]{64}$'),
 add column verdict jsonb, add column linked_message uuid;

-- Existing permissive policies cannot override the Edge-only boundary.
create policy spark_private_objects on storage.objects as restrictive for all to anon,authenticated
 using(bucket_id <> 'chat-attachments') with check(bucket_id <> 'chat-attachments');

create function public.spark_attachment_config(a uuid, changes jsonb, reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.spark_attachment_policy; old_value jsonb;
begin
 if not exists(select from public.profiles where user_id=a and is_admin and is_active) then raise insufficient_privilege; end if;
 select * into strict p from public.spark_attachment_policy for update;
 old_value:=to_jsonb(p)||jsonb_build_object('senders',coalesce((select jsonb_agg(user_id order by user_id) from public.spark_encrypted_senders),'[]'));
 if changes is null then return old_value; end if;
 if (changes->>'revision')::bigint is distinct from p.revision then raise exception 'stale policy'; end if;
 if changes ? 'target' then
   if not exists(select from public.profiles where user_id=(changes->>'target')::uuid) then raise insufficient_privilege; end if;
   if changes->'allow'='true'::jsonb then
     insert into public.spark_encrypted_senders values((changes->>'target')::uuid) on conflict do nothing;
   else delete from public.spark_encrypted_senders where user_id=(changes->>'target')::uuid; end if;
 end if;
 p:=jsonb_populate_record(p,changes-'singleton'-'revision');
 update public.spark_attachment_policy set revision=revision+1, enabled=p.enabled, stopped=p.stopped,
 direct=p.direct,groups=p.groups,channels=p.channels,images=p.images,documents=p.documents,archives=p.archives,
 max_mib=p.max_mib,user_mib=p.user_mib,ip_mib=p.ip_mib,user_rate=p.user_rate,ip_rate=p.ip_rate returning * into p;
 insert into public.spark_attachment_audit(actor,reason,previous,updated) values(a,reason,old_value,to_jsonb(p)||jsonb_build_object('senders',coalesce((select jsonb_agg(user_id order by user_id) from public.spark_encrypted_senders),'[]')));
 return to_jsonb(p)||jsonb_build_object('senders',coalesce((select jsonb_agg(user_id order by user_id) from public.spark_encrypted_senders),'[]'));
end $$;

create function public.spark_attachment_check(a uuid,d uuid,s text,k text,n bigint,writing boolean)
returns bigint language plpgsql security definer set search_path='' as $$
declare p public.spark_attachment_policy;
begin
 select * into strict p from public.spark_attachment_policy for share;
 if (p.enabled and not p.stopped and n between 1 and p.max_mib*1048576
 and case k when 'image' then p.images when 'document' then p.documents when 'archive' then p.archives else false end
 and exists(select from public.profiles where user_id=a and is_active)
 and case s when 'direct' then p.direct and exists(select from public.chat_conversations c where c.id=d and a in(c.participant_a,c.participant_b))
 else ((s='group' and p.groups) or (s='channel' and p.channels)) and exists(
 select from public.channels c join public.channel_members m on m.channel_id=c.id
 where c.id=d and c.type::text=s and m.user_id=a and
 (not writing or (s='group' and not coalesce(c.is_locked,false)) or (s='channel' and (m.role='admin' or c.created_by=a))))
 end) is not true then raise insufficient_privilege; end if;
 return p.revision;
end $$;

create function public.spark_attachment_claim(a uuid,d uuid,room boolean,k text,n bigint,addr inet,request_id uuid,locked boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.spark_attachment_policy; s text:='direct'; r bigint;
begin
 if room then select type into strict s from public.channels where id=d; end if;
 r:=public.spark_attachment_check(a,d,s,k,n,true);
 if locked and (k<>'archive' or not exists(select from public.spark_encrypted_senders where user_id=a)) then raise insufficient_privilege; end if;
 perform pg_advisory_xact_lock(28413502);
 select * into strict p from public.spark_attachment_policy;
 delete from public.spark_attachment_jobs where started<clock_timestamp()-interval '25 hours';
 update public.spark_attachment_jobs set status='expired' where status='pending' and started<clock_timestamp()-interval '120 seconds';
 if exists(select from public.spark_attachment_jobs where id=request_id) then return jsonb_build_object('error','DUPLICATE'); end if;
 if (select count(*) from public.spark_attachment_jobs where status='pending')>=2
 or exists(select from public.spark_attachment_jobs where status='pending' and actor=a)
 then return jsonb_build_object('error','BUSY'); end if;
 if (select count(*) filter(where actor=a and started>now()-interval '1 minute')>=p.user_rate
   or count(*) filter(where ip=addr and started>now()-interval '1 minute')>=p.ip_rate
   or coalesce(sum(bytes) filter(where actor=a),0)+n>p.user_mib*1048576::bigint
   or coalesce(sum(bytes) filter(where ip=addr),0)+n>p.ip_mib*1048576::bigint
   from public.spark_attachment_jobs where started>now()-interval '24 hours')
 then return jsonb_build_object('error','QUOTA'); end if;
 insert into public.spark_attachment_jobs(id,actor,ip,destination,scope,kind,bytes,revision,encrypted) values(request_id,a,addr,d,s,k,n,r,locked);
 return jsonb_build_object('revision',r,'scope',s);
end $$;

create or replace function public.spark_admit_chat_object() returns trigger
language plpgsql security definer set search_path='' as $$
declare r public.chat_upload_receipts;
begin
 if new.bucket_id<>'chat-attachments' then return new; end if;
 select * into strict r from public.chat_upload_receipts where path=new.name and state='reserved' for update;
 if auth.role() is distinct from 'service_role' or r.revision is distinct from public.spark_attachment_check(r.actor,r.destination,r.scope,r.kind,r.bytes,true)
 or (r.verdict->>'status') is distinct from 'clean' or r.digest is null or r.verdict->>'sha256' is distinct from r.digest
 or not coalesce((r.verdict->>'timestamp')::bigint between extract(epoch from clock_timestamp())-604800 and extract(epoch from clock_timestamp()),false)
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
 or not coalesce((r.verdict->>'timestamp')::bigint between extract(epoch from clock_timestamp())-604800 and extract(epoch from clock_timestamp()),false)
 or r.verdict->>'status' is distinct from 'clean' or r.digest is null
 or new.file_size is distinct from r.bytes or new.file_name is null or length(new.file_name)>255
 or new.file_name ~ '[[:cntrl:]/\\]' or lower(substring(new.file_name from '[^.]+$')) is distinct from substring(r.path from '[^.]+$')
 and not (r.path like '%.tgz' and lower(new.file_name) like '%.tar.gz')
 then raise insufficient_privilege; end if;
 update public.chat_upload_receipts set state='attached',linked_message=new.id where path=r.path;
 return new;
end $$;
drop trigger spark_link_chat on public.chat_messages;
drop trigger spark_link_channel on public.channel_messages;
create trigger spark_link_chat after insert or update on public.chat_messages for each row execute function public.spark_link_chat_object();
create trigger spark_link_channel after insert or update on public.channel_messages for each row execute function public.spark_link_chat_object();

create function public.spark_attachment_read(a uuid,object_path text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare r public.chat_upload_receipts; v bigint;
begin
 select * into strict r from public.chat_upload_receipts where path=object_path and state='attached' and digest is not null and verdict->>'status'='clean';
 v:=public.spark_attachment_check(a,r.destination,r.scope,r.kind,r.bytes,false);
 return jsonb_build_object('revision',v,'digest',r.digest,'bytes',r.bytes,'mime',r.mime,'scope',r.scope,'message',r.linked_message);
end $$;
revoke all on function public.spark_attachment_check(uuid,uuid,text,text,bigint,boolean),
 public.spark_attachment_config(uuid,jsonb,text), public.spark_attachment_claim(uuid,uuid,boolean,text,bigint,inet,uuid,boolean),
 public.spark_attachment_read(uuid,text) from public,anon,authenticated;
grant execute on function public.spark_attachment_config(uuid,jsonb,text),
 public.spark_attachment_claim(uuid,uuid,boolean,text,bigint,inet,uuid,boolean),public.spark_attachment_read(uuid,text) to service_role;
commit;
