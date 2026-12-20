begin;
-- Retain prior attempts when the worker reuses a durable job.
create table if not exists private.meeting_sms_attempts (
 job_key text not null, attempt integer not null, outcome text not null,
 processed_at timestamptz, reason text, primary key(job_key,attempt)
);
revoke all on private.meeting_sms_attempts from public,anon,authenticated;

create or replace function private.remember_meeting_sms_attempt()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.channel='sms' and old.status='failed' and new.status='pending' then
   insert into private.meeting_sms_attempts values
     (old.id::text,coalesce((old.context->>'delivery_retry')::int,0),old.status,old.processed_at,
      case when old.last_error ~ '^[A-Z_]{2,64}$' then old.last_error else 'SEND_FAILED' end)
   on conflict do nothing;
 end if;
 return new;
end $$;
revoke all on function private.remember_meeting_sms_attempt() from public,anon,authenticated;
create or replace trigger remember_meeting_sms_attempt after update of status on private.meeting_notification_jobs
 for each row execute function private.remember_meeting_sms_attempt();

create or replace function private.meeting_sms_retryable(j private.meeting_notification_jobs,m public.meetings)
returns boolean language sql stable set search_path='' as $$
 select j.channel='sms' and j.status='failed' and j.actor_id=auth.uid()
 and coalesce(j.last_error,'') !~ '(TRANSPORT|TIMEOUT|UNKNOWN|DUPLICATE)'
 and not exists(select from public.sms_dispatch_logs s where s.category='meeting'
   and starts_with(s.dispatch_key,'event:'||j.event_key||':')
   and (s.target_user_id=j.recipient_id or (j.recipient_id is null and s.target_phone=j.target_phone))
   and (s.status in ('sent','pending') or s.delivery_status='delivered'
        or s.provider_message_id is not null or s.error_text ~ '(TRANSPORT|TIMEOUT|UNKNOWN)'))
 and jsonb_array_length(j.meetings)=1 and j.meetings->0->>'id'=m.id::text
 and j.series_id=coalesce(m.series_id,m.id)
 and (case when j.event_type='series_cancel' then m.status='closed'
      else m.status<>'closed'
        and (m.request_local_date,m.start_time,m.end_time,m.location) is not distinct from
         (private.meeting_local_date(j.meetings->0->>'request_date'),j.meetings->0->>'start_time',
          j.meetings->0->>'end_time',j.meetings->0->>'location')
        and exists(select from private.meeting_recipients(to_jsonb(m)) r
          where r.recipient_id=j.recipient_id or r.target_phone=j.target_phone)
      end)
 and not exists(select from private.meeting_notification_jobs other_job
   where other_job.series_id=j.series_id and other_job.channel='sms'
     and other_job.event_key=j.event_key and other_job.id<>j.id
     and (other_job.recipient_id=j.recipient_id or other_job.target_phone=j.target_phone)
     and other_job.status in ('pending','processing','sent','uncertain'))
$$;
revoke all on function private.meeting_sms_retryable(private.meeting_notification_jobs,public.meetings) from public,anon,authenticated;


-- Only retry a single, confirmed failure with a current recipient and an unchanged meeting.
create or replace function private.can_retry_direct_sms(l public.sms_dispatch_logs,m public.meetings)
returns boolean language sql stable set search_path='' as $$
 select l.status='failed' and l.category='meeting' and l.triggered_by_user_id=m.user_id
 and l.meeting_id=m.id and l.event_type in ('invite','change','cancel','informee_invite','informee_change','informee_cancel')
 and coalesce(l.dispatch_key,'') not like 'event:calendar-schedule:%'
 and not exists(select from private.meeting_notification_jobs j where j.series_id=coalesce(m.series_id,m.id)
   and j.channel='sms' and starts_with(l.dispatch_key,'event:'||j.event_key||':'))
 and coalesce(l.error_text,'') !~ '(TRANSPORT|TIMEOUT|UNKNOWN|DUPLICATE)'
 and l.provider_message_id is null and l.delivery_status is distinct from 'delivered'
 and (l.event_type like '%cancel')=(m.status='closed')
 and (to_jsonb(m)->>'updated_at' is null or (to_jsonb(m)->>'updated_at')::timestamptz<=l.created_at)
 and exists(select from private.meeting_recipients(to_jsonb(m)) r
   where r.recipient_id=l.target_user_id or (l.target_user_id is null and r.target_phone=l.target_phone))
 and not exists(select from public.sms_dispatch_logs b where b.meeting_id=m.id and b.category='meeting'
   and b.event_type=l.event_type and b.id<>l.id
   and (b.target_user_id=l.target_user_id or (l.target_user_id is null and b.target_phone=l.target_phone))
   and (b.created_at>=l.created_at or (b.status in ('sent','pending') and b.message=l.message)))
 and not exists(select from public.deferred_sms_queue q where q.meeting_id=m.id and q.event_key='manual-'||l.id::text)
$$;
revoke all on function private.can_retry_direct_sms(public.sms_dispatch_logs,public.meetings) from public,anon,authenticated;

create or replace function public.resolve_failed_meeting_sms_v1(p_owner uuid,p_meeting_id uuid,p_log text)
returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('targetUserId',l.target_user_id,'mobiles',jsonb_build_array(l.target_phone),
   'meetingId',m.id,'eventKey','manual-'||l.id::text,'eventType',l.event_type,'category','meeting',
   'audience',l.audience,'mode',case when l.target_user_id is null then 'external' else 'dispatch' end)
 from public.meetings m join public.sms_dispatch_logs l on l.meeting_id=m.id
 where m.id=p_meeting_id and m.user_id=p_owner and l.id::text=p_log and private.can_retry_direct_sms(l,m)
$$;
revoke all on function public.resolve_failed_meeting_sms_v1(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.resolve_failed_meeting_sms_v1(uuid,uuid,text) to service_role;

create or replace function public.meeting_sms_receipts_v1(p_meeting_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 with owned as (
   select m.* from public.meetings m where m.id=p_meeting_id
     and m.user_id=auth.uid() and private.is_current_session_fully_authorized()
 ), people as (
   select distinct p.user_id::text uid,coalesce(nullif(trim(p.full_name),''),'کاربر جلسه') person,
          nullif(trim(p.phone),'') phone
   from owned m
   cross join lateral jsonb_array_elements_text(
     coalesce(to_jsonb(m.participant_user_ids),'[]') || coalesce(to_jsonb(m.notify_users),'[]') ||
     jsonb_build_array(m.user_id,m.meeting_manager)) a(uid)
   join public.profiles p on p.user_id::text=a.uid
   union
   select null,trim(n.person),case when count(distinct nullif(trim(c.phone),''))=1 then max(nullif(trim(c.phone),'')) end
   from owned m
   cross join lateral jsonb_array_elements_text(
     coalesce(to_jsonb(m.external_participants),'[]') || coalesce(to_jsonb(m.external_informees),'[]')) n(person)
   left join public.contacts_email c on c.user_id=m.user_id and trim(c.name)=trim(n.person)
   where nullif(trim(n.person),'') is not null group by trim(n.person)
 ), roster as (
   select *,right(regexp_replace(phone,'[^0-9]','','g'),10) digits from people
   union all
   select distinct null,trim(pt.name),null,null from owned m join public.participants pt on pt.meeting_id=m.id
   where nullif(trim(pt.name),'') is not null and not exists(select from people r where r.person=trim(pt.name))
 ), history(items) as (
 select coalesce((select jsonb_agg(jsonb_build_object(
   'id','log-'||l.id::text,'recipient',coalesce(p.full_name,'مخاطب'),
   'uid',l.target_user_id,'phone',coalesce(nullif(l.target_phone,''),p.phone),'suffix',right(l.target_phone,4),'kind',l.event_type,'subject',m.subject,
   'state',l.status,'at',l.created_at,'attempt',case when l.dispatch_key like 'event:manual-%' then 1 else 0 end,
   'log',l.id,'checked',l.delivery_checked_at,'delivery',l.delivery_status,'reason',substring(l.error_text from '^[A-Z_]{2,64}'),
   'retryable',private.can_retry_direct_sms(l,m)
 ) order by l.created_at desc)
 from public.meetings m join public.sms_dispatch_logs l on l.meeting_id=m.id
 left join public.profiles p on p.user_id=l.target_user_id
 where m.id=p_meeting_id and m.user_id=auth.uid() and private.is_current_session_fully_authorized()
 and l.category='meeting' and not exists(select from private.meeting_notification_jobs j
   where j.series_id=coalesce(m.series_id,m.id) and j.channel='sms'
   and starts_with(l.dispatch_key,'event:'||j.event_key||':'))),'[]'::jsonb)
 || coalesce((select jsonb_agg(jsonb_build_object(
   'id','queue-'||q.id::text||'-'||coalesce(t.n,0),'recipient',coalesce(p.full_name,'مخاطب'),
   'uid',q.target_user_id,'phone',coalesce(t.phone,p.phone),'suffix',right(t.phone,4),'kind',q.event_type,'subject',m.subject,'state',q.status,'attempt',0,
   'retryable',false,'scheduled',q.available_at))
 from public.meetings m join public.deferred_sms_queue q on q.meeting_id=m.id
 left join public.profiles p on p.user_id=q.target_user_id
 left join lateral jsonb_array_elements_text(to_jsonb(q.target_phones)) with ordinality t(phone,n) on true
 where m.id=p_meeting_id and m.user_id=auth.uid() and private.is_current_session_fully_authorized()
 and q.category='meeting' and q.status in ('pending','processing')),'[]'::jsonb)
 || coalesce(jsonb_agg(jsonb_build_object(
   'id',j.id::text,'recipient',coalesce(nullif(p.full_name,''),nullif(j.context->>'full_name',''),'مخاطب'),
   'uid',j.recipient_id,'phone',coalesce(nullif(log.target_phone,''),j.target_phone,p.phone),'suffix',right(j.target_phone,4),'kind',j.event_type,'subject',j.meetings->0->>'subject',
   'state',j.status,'at',j.processed_at,'attempt',coalesce((j.context->>'delivery_retry')::int,0),
   'log',log.id,'checked',log.delivery_checked_at,'delivery',log.delivery_status,
   'reason',case when j.last_error ~ '^[A-Z_]{2,64}$' then j.last_error end,
   'retryable',private.meeting_sms_retryable(j,m),
   'past',(select jsonb_agg(jsonb_build_object('attempt',h.attempt,'state',h.outcome,'at',h.processed_at,'reason',h.reason)
           order by h.attempt) from private.meeting_sms_attempts h where h.job_key=j.id::text)
 ) order by j.processed_at desc nulls first,j.id),'[]'::jsonb)
 from public.meetings m join private.meeting_notification_jobs j on j.series_id=coalesce(m.series_id,m.id)
 left join public.profiles p on p.user_id=j.recipient_id
 left join lateral (
   select l.id,l.target_phone,l.delivery_checked_at,l.delivery_status from public.sms_dispatch_logs l where l.category='meeting'
   and l.dispatch_key='event:'||j.event_key||
      case when coalesce((j.context->>'delivery_retry')::int,0)>0 then ':retry:'||(j.context->>'delivery_retry') else '' end||
      case when j.recipient_id is not null then ':sms:user:'||j.recipient_id::text else ':sms:phone:'||j.target_phone end
   limit 1
 ) log on true
 where m.id=p_meeting_id and m.user_id=auth.uid() and private.is_current_session_fully_authorized()
 and j.channel='sms' and exists(select from jsonb_array_elements(j.meetings) e where e->>'id'=m.id::text)
 ), events as (
   select e.item, e.ord, right(regexp_replace(e.item->>'phone','[^0-9]','','g'),10) digits
   from history cross join lateral jsonb_array_elements(items) with ordinality e(item,ord)
 ), matched as (
   select e.*,coalesce(person.person,contact.person) person,person.uid matched_uid from events e
   left join lateral (
     select min(r.person) person,min(r.uid) uid from roster r
     where case when e.item->>'uid' is not null then r.uid=(e.item->>'uid')
                else length(e.digits)=10 and r.digits=e.digits end
     having count(*)=1
   ) person on true
   left join lateral (
     select min(trim(c.name)) person from owned m
     join public.contacts_email c on c.user_id=m.user_id
     where e.item->>'uid' is null and person.person is null and length(e.digits)=10
       and not exists(select from roster rr where rr.digits=e.digits)
       and right(regexp_replace(c.phone,'[^0-9]','','g'),10)=e.digits
     having count(distinct trim(c.name))=1
   ) contact on true
 )
 select coalesce((select jsonb_agg((e.item-'uid'-'log')||jsonb_build_object(
   'recipient',coalesce(nullif(e.person,''),nullif(nullif(e.item->>'recipient','مخاطب'),''),'گیرنده بدون نام ثبت‌شده'),
   'lookupReason',case when l.id is null then 'no_log'
     when sp.id is null then 'no_provider' when not sp.is_active then 'inactive'
     when sp.provider_type is distinct from 'rahyab_rest' then 'unsupported'
     when nullif(trim(l.provider_message_id::text),'') is null then 'missing_id' end,
   'lookup',case when sp.provider_type='rahyab_rest' and sp.is_active and nullif(trim(l.provider_message_id::text),'') is not null
                     and l.status='sent' and coalesce(l.delivery_status,'pending') not in ('delivered','not_delivered','blocked')
                     then l.id end
 ) order by e.ord)
 from matched e left join public.sms_dispatch_logs l on l.id::text=(e.item->>'log')
 left join public.sms_providers sp on sp.id=l.provider_id),'[]'::jsonb)
 || coalesce((select jsonb_agg(jsonb_build_object(
   'id','person-'||coalesce(r.uid,r.person),'recipient',r.person,'phone',r.phone,
   'state',case when r.phone is null then 'no_phone' else 'no_record' end,
   'attempt',0,'kind','roster','retryable',false) order by r.person)
 from roster r where not exists(select from matched e where
   (r.uid is not null and coalesce(e.item->>'uid',e.matched_uid)=r.uid) or
   (r.uid is null and e.item->>'uid' is null and e.person=r.person))),'[]'::jsonb)
$$;

create or replace function public.retry_meeting_sms_v1(p_meeting_id uuid,p_job text,p_attempt integer)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if private.is_current_session_fully_authorized() is not true then return false; end if;
 perform 1 from public.meetings where id=p_meeting_id and user_id=auth.uid() for update;
 if not found then return false; end if;
 update private.meeting_notification_jobs j
 set status='pending',available_at=now(),lease=null,processed_at=null,last_error=null,
     context=coalesce(j.context,'{}'::jsonb)||jsonb_build_object('delivery_retry',p_attempt+1)
 from public.meetings m where m.id=p_meeting_id and m.user_id=auth.uid()
 and j.series_id=coalesce(m.series_id,m.id) and j.id::text=p_job
 and coalesce((j.context->>'delivery_retry')::int,0)=p_attempt
 and private.meeting_sms_retryable(j,m);
 return found;
end $$;
revoke all on function public.meeting_sms_receipts_v1(uuid), public.retry_meeting_sms_v1(uuid,text,integer) from public,anon;
grant execute on function public.meeting_sms_receipts_v1(uuid), public.retry_meeting_sms_v1(uuid,text,integer) to authenticated;
notify pgrst,'reload schema';
commit;
