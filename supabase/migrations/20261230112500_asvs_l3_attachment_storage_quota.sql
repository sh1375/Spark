begin;
-- Persistent per-user quota in addition to the pre-existing per-request and
-- rolling chat limits. Count stored objects and in-flight reservations across
-- chat, task and minutes attachments. Never remove a user's files for quota.
create table private.spark_attachment_storage_limits_v1 (
  singleton boolean primary key default true check(singleton),
  max_bytes bigint not null default 10737418240 check(max_bytes between 52428800 and 1099511627776),
  max_files integer not null default 10000 check(max_files between 1 and 1000000)
);
insert into private.spark_attachment_storage_limits_v1 default values;
create table private.spark_attachment_storage_reservations_v1 (
  bucket_id text not null check(bucket_id in ('chat-attachments','task-attachments','minutes-attachments')),
  object_path text not null check(octet_length(object_path) between 1 and 512),
  actor uuid not null,
  bytes bigint not null check(bytes between 1 and 52428800),
  expires_at timestamptz not null,
  primary key(bucket_id,object_path)
);
create index spark_attachment_storage_reservations_actor_v1
  on private.spark_attachment_storage_reservations_v1(actor,expires_at);
create index spark_attachment_storage_reservations_expiry_v1
  on private.spark_attachment_storage_reservations_v1(expires_at);
create index if not exists spark_attachment_receipts_actor_quota_v1 on public.chat_upload_receipts(actor);
create index if not exists spark_minutes_attachments_uploader_quota_v1 on public.minutes_attachments(uploaded_by_user_id);
alter table private.spark_attachment_storage_limits_v1 enable row level security;
alter table private.spark_attachment_storage_reservations_v1 enable row level security;
revoke all on private.spark_attachment_storage_limits_v1,private.spark_attachment_storage_reservations_v1
  from public,anon,authenticated,service_role;

create function private.spark_storage_size_for_quota_v1(m jsonb, fallback bigint)
returns bigint language sql immutable set search_path='' as $$
 select greatest(coalesce(fallback,0),
   case when coalesce(m->>'size','') ~ '^[0-9]{1,12}$'
        then (m->>'size')::bigint else coalesce(fallback,52428800) end)
$$;
revoke all on function private.spark_storage_size_for_quota_v1(jsonb,bigint) from public,anon,authenticated,service_role;

create function public.spark_reserve_attachment_storage_v1(
  p_actor uuid,p_bucket text,p_path text,p_bytes bigint
) returns boolean language plpgsql security definer set search_path='' as $$
declare lim private.spark_attachment_storage_limits_v1;
  used_bytes numeric;
  used_files bigint;
begin
  if p_actor is null or p_bucket is null or p_bucket not in ('chat-attachments','task-attachments','minutes-attachments')
    or p_path is null or octet_length(p_path) not between 1 and 512
    or p_bytes is null or p_bytes not between 1 and 52428800
    or not exists(select from public.profiles where user_id=p_actor and is_active)
  then return false; end if;
  -- Different destinations/buckets share the same per-user lock.
  perform pg_advisory_xact_lock(hashtextextended('spark-attachment-storage:'||p_actor::text,0));
  select * into strict lim from private.spark_attachment_storage_limits_v1 for share;
  -- Only expired quota reservations are removed, never actual objects.
  delete from private.spark_attachment_storage_reservations_v1
    where actor=p_actor and expires_at<=clock_timestamp();
  delete from private.spark_attachment_storage_reservations_v1 q
    where q.actor=p_actor and exists(select from storage.objects o where o.bucket_id=q.bucket_id and o.name=q.object_path);
  -- Reap a bounded number of stale reservations for inactive accounts too.
  delete from private.spark_attachment_storage_reservations_v1 q
    using (select bucket_id,object_path from private.spark_attachment_storage_reservations_v1
      where expires_at<=clock_timestamp() order by expires_at limit 64 for update skip locked) expired
    where q.bucket_id=expired.bucket_id and q.object_path=expired.object_path;
  if exists(select from storage.objects where bucket_id=p_bucket and name=p_path) then return false; end if;
  if exists(select from private.spark_attachment_storage_reservations_v1 where bucket_id=p_bucket and object_path=p_path)
    then return false; end if;

  with owned_objects as (
    select o.bucket_id,o.name,private.spark_storage_size_for_quota_v1(o.metadata,r.bytes) bytes
      from public.chat_upload_receipts r join storage.objects o on o.bucket_id='chat-attachments' and o.name=r.path
      where r.actor=p_actor
    union all
    -- Include legacy direct-chat objects named under this user's namespace
    -- even when a historical admission receipt is no longer available.
    select o.bucket_id,o.name,private.spark_storage_size_for_quota_v1(o.metadata,null) bytes
      from storage.objects o where o.bucket_id='chat-attachments' and o.name like p_actor::text||'/%'
    union all
    select o.bucket_id,o.name,private.spark_storage_size_for_quota_v1(o.metadata,m.size_bytes) bytes
      from public.minutes_attachments m join storage.objects o on o.bucket_id='minutes-attachments' and o.name=m.storage_path
      where m.uploaded_by_user_id=p_actor
    union all
    select o.bucket_id,o.name,private.spark_storage_size_for_quota_v1(o.metadata,null) bytes
      from storage.objects o where o.bucket_id='task-attachments' and o.name like p_actor::text||'/%'
  ), counted as (
    select max(bytes) bytes from owned_objects group by bucket_id,name
    union all
    select q.bytes from private.spark_attachment_storage_reservations_v1 q where q.actor=p_actor
      and q.expires_at>clock_timestamp()
      and not exists(select from storage.objects o where o.bucket_id=q.bucket_id and o.name=q.object_path)
  )
  select count(*),coalesce(sum(bytes),0) into used_files,used_bytes from counted;
  if used_files>=lim.max_files or used_bytes+p_bytes>lim.max_bytes then return false; end if;
  insert into private.spark_attachment_storage_reservations_v1(bucket_id,object_path,actor,bytes,expires_at)
    values(p_bucket,p_path,p_actor,p_bytes,clock_timestamp()+interval '10 minutes');
  return true;
end $$;
revoke all on function public.spark_reserve_attachment_storage_v1(uuid,text,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.spark_reserve_attachment_storage_v1(uuid,text,text,bigint) to service_role;
-- The minutes client already uses the authenticated upload Edge Function.
-- Match the existing server-only restriction for chat and task objects, without
-- changing read/delete policies or current records.
create policy spark_minutes_attachment_quota_insert_v1 on storage.objects as restrictive
  for insert to anon,authenticated with check(bucket_id<>'minutes-attachments');
create policy spark_minutes_attachment_quota_update_v1 on storage.objects as restrictive
  for update to anon,authenticated using(bucket_id<>'minutes-attachments')
  with check(bucket_id<>'minutes-attachments');
notify pgrst,'reload schema';
commit;
