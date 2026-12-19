-- Apply as the database owner. The scheduler and SMS policy remain administrator-controlled.
begin;

-- Keep the existing worker, policy, channel checks and idempotency keys.
-- Abort on an unknown baseline rather than silently replacing newer delivery logic.
do $patch$
declare
  materializer text := pg_get_functiondef('private.materialize_series_reminders()'::regprocedure);
  claimant text := pg_get_functiondef('private.claim_meeting_delivery_jobs(integer,uuid,uuid,text)'::regprocedure);
begin
  if position('t.series_id is not null and t.status' in materializer)=0
     or position('''series'',m.series_id' in materializer)=0
     or position('where m.series_id=j.series_id and m.status' in claimant)=0 then
    raise exception 'Unexpected meeting scheduler baseline. Review before applying.';
  end if;
  materializer := replace(materializer,'t.series_id is not null and t.status',
    '(t.series_id is not null or t.status_type=''scheduled'') and t.status');
  materializer := replace(materializer,'''series'',m.series_id','''series'',coalesce(m.series_id,m.id)');
  -- Exclude ineligible recipients before LIMIT so unanswered invitations cannot starve the queue.
  materializer := replace(materializer,'candidate where not exists',
    $filter$candidate where (candidate.target_phone is null or t.series_id is not null or t.send_sms is true)
      and not exists(select 1 from public.meeting_inbox i where i.meeting_id=t.id and i.user_id=candidate.recipient_id and i.status in ('pending','declined'))
      and not exists$filter$);
  materializer := replace(materializer,'if r.recipient_id is not null and exists',
    'if m.series_id is null and r.target_phone is not null and m.send_sms is not true then continue; end if;
     if r.recipient_id is not null and exists');
  claimant := replace(claimant,'where m.series_id=j.series_id and m.status',
    $claim$where (m.series_id=j.series_id or
      (j.event_type='series_reminder' and m.series_id is null and m.id=j.series_id
       and m.status_type='scheduled' and m.user_id=j.actor_id
       and (j.target_phone is null or m.send_sms is true)))
      and (j.event_type<>'series_reminder' or m.reminder_minutes=(e->>'reminder_minutes')::integer)
      and m.status$claim$);
  execute materializer;
  execute claimant;
end $patch$;

-- Resolve only pending approvals assigned to the caller, including delegates.
create function public.my_pending_minutes_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object(
   'approval_id',a.id,'minute_id',a.minute_id,'revision_number',a.revision_number,
   'meeting_title',m.meeting_title_snapshot,'meeting_date',m.meeting_date_snapshot,
   'secretary_name',m.secretary_name_snapshot,'approval_mode',m.approval_mode,
   'submitted_at',m.submitted_at,'my_status',a.status,'updated_at',a.updated_at,
   'is_delegate',a.delegate_user_id is not distinct from auth.uid(),
   'delegate_user_id',a.delegate_user_id,'delegate_name',d.full_name,
   'original_approver_name',p.full_name) order by a.updated_at desc),'[]'::jsonb)
 from public.minutes_approvals a join public.minutes m on m.id=a.minute_id
 left join public.profiles p on p.user_id=a.approver_user_id
 left join public.profiles d on d.user_id=a.delegate_user_id
 where private.is_current_session_fully_authorized()
   and auth.uid() in (a.approver_user_id,a.delegate_user_id)
   and a.status='pending' and m.status='pending_approval' and a.revision_number=m.revision_number
$$;

create table private.decision_reader_units (
 decision_id uuid references public.minutes_decisions(id) on delete cascade,
 unit_id uuid references public.org_units(id) on delete cascade,
 primary key(decision_id,unit_id)
);
create index decision_reader_units_by_unit on private.decision_reader_units(unit_id,decision_id);
revoke all on private.decision_reader_units from public,anon,authenticated;

-- The existing draft RPC checks authorship and version. Keep assignments in the same transaction.
alter function public._sync_minutes_decisions(uuid,jsonb,uuid[]) rename to _sync_minutes_decisions_before_units;
revoke all on function public._sync_minutes_decisions_before_units(uuid,jsonb,uuid[]) from public,anon,authenticated;
create function public._sync_minutes_decisions(p_minute_id uuid,p_decisions jsonb,p_deleted_decision_ids uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; item jsonb; decision uuid;
begin
 result:=public._sync_minutes_decisions_before_units(p_minute_id,p_decisions,p_deleted_decision_ids);
 for item in select value from jsonb_array_elements(p_decisions) where value ? 'related_unit_ids' loop
   decision:=(item->>'id')::uuid;
   if not exists(select from public.minutes_decisions where id=decision and minute_id=p_minute_id) then
     raise exception 'Invalid related decision';
   end if;
   delete from private.decision_reader_units where decision_id=decision;
   insert into private.decision_reader_units(decision_id,unit_id)
     select distinct decision,value::uuid from jsonb_array_elements_text(item->'related_unit_ids');
 end loop;
 return result;
end $$;
revoke all on function public._sync_minutes_decisions(uuid,jsonb,uuid[]) from public,anon,authenticated;

create function public.decision_unit_links_v1(p_minute_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(id,units),'{}'::jsonb) from (
   select d.id,jsonb_agg(l.unit_id order by l.unit_id) units
   from private.decision_reader_units l join public.minutes_decisions d on l.decision_id=d.id
   join public.minutes m on m.id=d.minute_id
   where m.id=p_minute_id and private.is_current_session_fully_authorized()
     and (public.is_current_user_admin() or auth.uid() in (m.created_by_user_id,m.secretary_user_id,m.chair_user_id))
   group by d.id
 ) links
$$;

-- No access to parent minutes, attachments, assignment mutations or completion RPCs is granted.
create function public.my_unit_decisions_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'title',d.title,
   'description',d.description,'status',d.status) order by m.submitted_at desc,d.id),'[]'::jsonb)
 from public.minutes_decisions d join public.minutes m on m.id=d.minute_id
 where m.status='published' and private.is_current_session_fully_authorized()
 and exists (
   select from private.decision_reader_units l
   join public.org_positions p on p.unit_id=l.unit_id
   join public.org_position_members u on u.position_id=p.id
   where l.decision_id=d.id and u.user_id=auth.uid()
     and (u.start_date is null or u.start_date <= (now() at time zone 'Asia/Tehran')::date)
     and (u.end_date is null or u.end_date >= (now() at time zone 'Asia/Tehran')::date)
 )
$$;
revoke all on function public.my_unit_decisions_v1(),public.decision_unit_links_v1(uuid),public.my_pending_minutes_v1() from public,anon;
grant execute on function public.my_unit_decisions_v1(),public.decision_unit_links_v1(uuid),public.my_pending_minutes_v1() to authenticated;
notify pgrst,'reload schema';
commit;
