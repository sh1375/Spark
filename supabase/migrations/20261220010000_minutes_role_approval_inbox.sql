begin;

-- Keep pre-existing signatory approval, secretary confirmation and publication
-- commands. Track the chair's pre-publication decision separately so approval
-- need not publish the document immediately.
create table private.minutes_chair_publication_ready (
  minute_id uuid primary key references public.minutes(id) on delete cascade,
  revision_number integer not null,
  minute_updated_at timestamptz not null,
  chair_user_id uuid not null,
  approved_at timestamptz not null default clock_timestamp()
);
revoke all on private.minutes_chair_publication_ready from public,anon,authenticated;

create function private.minutes_ready_stage(p_minute public.minutes) returns text
language sql stable set search_path='' as $$
  select case
    when p_minute.submitted_at is null or p_minute.status not in ('pending_approval','approved')
      then null
    when p_minute.approval_mode='system' and (
      p_minute.status <> 'approved'
      or not exists(select from public.minutes_approvals a where a.minute_id=p_minute.id
        and a.revision_number=p_minute.revision_number)
      or exists(select from public.minutes_approvals a where a.minute_id=p_minute.id
        and a.revision_number=p_minute.revision_number and a.status is distinct from 'approved')
    ) then null
    when p_minute.approval_mode not in ('system','in_person') or p_minute.approval_mode is null then null
    when p_minute.secretary_confirmed_at is null
      and (p_minute.approval_mode='system' or p_minute.status='pending_approval') then 'secretary'
    when p_minute.secretary_confirmed_at is null then null
    when p_minute.chair_confirmed_at is not null or exists(
      select from private.minutes_chair_publication_ready ready
      where ready.minute_id=p_minute.id and ready.revision_number=p_minute.revision_number
        and ready.minute_updated_at=p_minute.updated_at
        and ready.chair_user_id=p_minute.chair_user_id
    ) then 'publish'
    else 'chair'
  end
$$;
revoke all on function private.minutes_ready_stage(public.minutes) from public,anon,authenticated;

create function public.my_pending_minutes_v2(p_minute_id uuid default null) returns jsonb
language sql stable security definer set search_path='' as $$
  with session_scope as materialized (
    select auth.uid() as user_id where auth.uid() is not null and private.is_current_session_fully_authorized()
      and private.current_user_has_permission_v1('minutes_approve')
  ), assigned as (
    select m.*, s.user_id as viewer_id, a.id as signer_id,
      a.approver_user_id, a.delegate_user_id,
      case when a.id is not null then 'signatory' else private.minutes_ready_stage(m) end as inbox_stage
    from session_scope s join public.minutes m
      on m.submitted_at is not null and m.status in ('pending_approval','approved')
      and (p_minute_id is null or m.id=p_minute_id)
    left join lateral (
      select pending.id,pending.approver_user_id,pending.delegate_user_id
      from public.minutes_approvals pending
      where pending.minute_id=m.id and pending.revision_number=m.revision_number
        and pending.status='pending' and m.status='pending_approval' and m.approval_mode='system'
        and s.user_id in (pending.approver_user_id,pending.delegate_user_id)
      order by (pending.approver_user_id=s.user_id) desc, pending.id limit 1
    ) a on true
    where a.id is not null or s.user_id in (m.secretary_user_id,m.chair_user_id)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'approval_id',coalesce(m.signer_id,m.id),'minute_id',m.id,'revision_number',m.revision_number,
    'minute_number',coalesce(nullif(to_jsonb(m)->>'official_number',''),nullif(to_jsonb(m)->>'minute_number',''),nullif(to_jsonb(m)->>'minutes_number',''),nullif(to_jsonb(m)->>'document_number','')),
    'meeting_title',m.meeting_title_snapshot,'meeting_date',m.meeting_date_snapshot,
    'secretary_name',m.secretary_name_snapshot,'approval_mode',m.approval_mode,
    'submitted_at',m.submitted_at,'updated_at',m.updated_at,'stage',m.inbox_stage,
    'sender_name',p.full_name,'sender_is_creator_fallback',submission.actor_user_id is null,
    'is_delegate',m.delegate_user_id is not distinct from m.viewer_id,
    'original_approver_name',original.full_name,'delegate_name',delegated.full_name
  ) order by m.submitted_at desc,m.id),'[]'::jsonb)
  from assigned m
  left join lateral (
    select l.actor_user_id from public.minutes_audit_log l
    where l.minute_id=m.id and l.revision_number=m.revision_number
      and l.action in ('minute_submitted','minute_resubmitted')
    order by l.created_at desc,l.id desc limit 1
  ) submission on true
  left join public.profiles p on p.user_id=coalesce(submission.actor_user_id,m.created_by_user_id)
  left join public.profiles original on original.user_id=m.approver_user_id
  left join public.profiles delegated on delegated.user_id=m.delegate_user_id
  where m.inbox_stage='signatory'
    or (m.inbox_stage='secretary' and m.viewer_id=m.secretary_user_id)
    or (m.inbox_stage in ('chair','publish') and m.viewer_id=m.chair_user_id)
$$;
revoke all on function public.my_pending_minutes_v2(uuid) from public,anon;
grant execute on function public.my_pending_minutes_v2(uuid) to authenticated;

create function public.my_pending_minutes_count_v2() returns integer
language sql stable security invoker set search_path='' as $$
  select jsonb_array_length(public.my_pending_minutes_v2())
$$;
revoke all on function public.my_pending_minutes_count_v2() from public,anon;
grant execute on function public.my_pending_minutes_count_v2() to authenticated;


-- The existing publication command performs the canonical publish,
-- notifications and audit. Preserve it as an internal-only implementation,
-- and enforce the same chair-stage guard for already cached clients.
alter function public.confirm_and_publish_minutes_by_chair(uuid,timestamptz)
  rename to confirm_and_publish_minutes_by_chair_before_inbox;
revoke all on function public.confirm_and_publish_minutes_by_chair_before_inbox(uuid,timestamptz)
  from public,anon,authenticated;

create function public.minutes_inbox_step_v2(
  p_minute_id uuid,p_revision_number integer,p_expected_updated_at timestamptz,p_stage text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.minutes; actor uuid := auth.uid();
begin
  if actor is null or private.is_current_session_fully_authorized() is not true
     or private.current_user_has_permission_v1('minutes_approve') is not true then
    return jsonb_build_object('success',false,'error_code','MINUTES_NO_PERMISSION');
  end if;
  if p_stage is null or p_stage not in ('secretary','chair','publish') then
    return jsonb_build_object('success',false,'error_code','MINUTES_INVALID_STAGE');
  end if;
  select * into m from public.minutes where id=p_minute_id
    and ((p_stage='secretary' and secretary_user_id=actor)
      or (p_stage in ('chair','publish') and chair_user_id=actor)) for update;
  if not found then return jsonb_build_object('success',false,'error_code','MINUTES_NO_PERMISSION'); end if;
  if p_revision_number is distinct from m.revision_number
     or p_expected_updated_at is distinct from m.updated_at then
    return jsonb_build_object('success',false,'error_code','MINUTES_VERSION_CONFLICT');
  end if;
  if p_stage is distinct from private.minutes_ready_stage(m) then
    return jsonb_build_object('success',false,'error_code','MINUTES_INVALID_STAGE');
  end if;

  if p_stage='secretary' then
    return to_jsonb(public.confirm_minutes_by_secretary(m.id,m.updated_at));
  elsif p_stage='chair' then
    insert into private.minutes_chair_publication_ready(minute_id,revision_number,minute_updated_at,chair_user_id)
      values(m.id,m.revision_number,m.updated_at,actor)
      on conflict (minute_id) do update set revision_number=excluded.revision_number,
        minute_updated_at=excluded.minute_updated_at,chair_user_id=excluded.chair_user_id,
        approved_at=clock_timestamp();
    insert into public.minutes_audit_log(minute_id,actor_user_id,action,entity_type,entity_id,revision_number)
      values(m.id,actor,'chair_ready_to_publish','minute',m.id,m.revision_number);
    -- This updates the canonical row and drives inbox refresh over existing
    -- realtime subscriptions, but does not publish or alter legacy approval state.
    update public.minutes set updated_at=clock_timestamp() where id=m.id returning * into m;
    update private.minutes_chair_publication_ready set minute_updated_at=m.updated_at where minute_id=m.id;
    return jsonb_build_object('success',true,'stage','publish');
  end if;

  return to_jsonb(public.confirm_and_publish_minutes_by_chair_before_inbox(m.id,m.updated_at));
end
$$;
revoke all on function public.minutes_inbox_step_v2(uuid,integer,timestamptz,text) from public,anon;
grant execute on function public.minutes_inbox_step_v2(uuid,integer,timestamptz,text) to authenticated;

create function public.confirm_and_publish_minutes_by_chair(p_minute_id uuid,p_expected_updated_at timestamptz)
returns jsonb language sql security definer set search_path='' as $$
  select public.minutes_inbox_step_v2(p_minute_id,
    (select m.revision_number from public.minutes m where m.id=p_minute_id),
    p_expected_updated_at,'publish')
$$;
revoke all on function public.confirm_and_publish_minutes_by_chair(uuid,timestamptz) from public,anon;
grant execute on function public.confirm_and_publish_minutes_by_chair(uuid,timestamptz) to authenticated;

notify pgrst,'reload schema';
commit;
