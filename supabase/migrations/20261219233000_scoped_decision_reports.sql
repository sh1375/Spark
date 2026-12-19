begin;

-- Personal reports consume the same authorized row source and status/deadline
-- filters as «مصوبات من». Management reports use the existing follow-up scope;
-- read-only related-unit links never promote a row into either scope.
create function public.scoped_decision_report_v1(
  p_filters jsonb default '{}', p_limit integer default 25, p_offset integer default 0
) returns jsonb language sql stable security invoker set search_path='' as $$
  with input as (
    select coalesce(p_filters->>'scope','mine') scope,
      (p_filters->>'legacy_roots') is not distinct from 'true' legacy_roots,
      nullif(btrim(p_filters->>'query'),'') query,
      nullif(p_filters->>'status','') status,
      nullif(p_filters->>'priority','') priority,
      case when p_filters->>'overdue'='true' then 'overdue' end deadline,
      nullif(p_filters->>'unit_id','')::uuid unit_id,
      nullif(p_filters->>'owner_id','')::uuid owner_id,
      nullif(p_filters->>'follower_id','')::uuid follower_id,
      nullif(p_filters->>'minute_id','')::uuid minute_id,
      coalesce(nullif(p_filters->>'created_from',''),nullif(p_filters->>'date_from',''))::date created_from,
      coalesce(nullif(p_filters->>'created_to',''),nullif(p_filters->>'date_to',''))::date created_to,
      nullif(p_filters->>'due_from','')::date due_from,
      nullif(p_filters->>'due_to','')::date due_to,
      nullif(p_filters->'decision_ids','null'::jsonb) decision_ids,
      nullif(p_filters->'history_types','null'::jsonb) history_types
    where auth.uid() is not null and private.is_current_session_fully_authorized() is true
  ), first_page as materialized (
    select to_jsonb(d) row_data, d.id, d.minute_id, d.responsible_unit_id,
      d.primary_owner_user_id owner_id, d.overdue, d.due_date
    from input i cross join lateral public.get_my_minutes_decisions(
      p_status=>i.status, p_priority=>i.priority, p_search=>null,
      p_requires_followup=>null, p_deadline_state=>i.deadline,
      p_due_from=>i.due_from, p_due_to=>i.due_to,
      p_limit=>100,p_offset=>0) d
    where i.scope='mine'
    union all
    select to_jsonb(d) row_data, d.id, d.minute_id, d.responsible_unit_id,
      d.primary_owner_user_id owner_id,d.overdue,d.due_date
    from input i cross join lateral public.get_trackable_minutes_decisions(
      p_search=>null, p_meeting_id=>null, p_owner_user_id=>i.owner_id,
      p_responsible_unit_id=>i.unit_id, p_status=>i.status, p_priority=>i.priority,
      p_requires_followup=>null, p_has_open_obstacle=>null, p_deadline_state=>i.deadline,
      p_start_from=>null, p_start_to=>null, p_due_from=>i.due_from, p_due_to=>i.due_to,
      p_limit=>100,p_offset=>0) d
    where i.scope='trackable'
  ), first_page_meta as (
    select count(*) as page_size,
      coalesce(max((r.row_data->>'total_count')::bigint), count(*)) as total
    from first_page r
  ), additional_offsets as (
    -- Follow the canonical RPC's total and actual initial page size so a
    -- deployment-side cap can never make the report silently omit later rows.
    select g.amount
    from first_page_meta m cross join lateral
      generate_series(m.page_size,least(m.total,2147483647)-1,greatest(m.page_size,1)) g(amount)
    where m.page_size>0
  ), pages as materialized (
    select * from first_page
    union all
    select to_jsonb(d) row_data, d.id, d.minute_id, d.responsible_unit_id,
      d.primary_owner_user_id owner_id, d.overdue, d.due_date
    from input i cross join additional_offsets offsets cross join lateral public.get_my_minutes_decisions(
      p_status=>i.status, p_priority=>i.priority, p_search=>null,
      p_requires_followup=>null, p_deadline_state=>i.deadline,
      p_due_from=>i.due_from, p_due_to=>i.due_to,
      p_limit=>100,p_offset=>offsets.amount::integer) d
    where i.scope='mine'
    union all
    select to_jsonb(d) row_data, d.id, d.minute_id, d.responsible_unit_id,
      d.primary_owner_user_id owner_id,d.overdue,d.due_date
    from input i cross join additional_offsets offsets cross join lateral public.get_trackable_minutes_decisions(
      p_search=>null, p_meeting_id=>null, p_owner_user_id=>i.owner_id,
      p_responsible_unit_id=>i.unit_id, p_status=>i.status, p_priority=>i.priority,
      p_requires_followup=>null, p_has_open_obstacle=>null, p_deadline_state=>i.deadline,
      p_start_from=>null, p_start_to=>null, p_due_from=>i.due_from, p_due_to=>i.due_to,
      p_limit=>100,p_offset=>offsets.amount::integer) d
    where i.scope='trackable'
  ), candidates as materialized (
    select (p.row_data-'total_count') || jsonb_build_object('created_at', dates.created_at) row_data,
      p.id, p.minute_id, p.responsible_unit_id, p.owner_id, dates.created_at,
      p.overdue, p.due_date
    from pages p cross join input i
    -- Getter projections vary across deployed baselines. Read the actual
    -- registration time under caller RLS, never substitute updated_at.
    left join lateral (
      select coalesce(base.created_at, nullif(p.row_data->>'created_at','')::timestamptz) created_at
      from (select 1) anchor
      left join public.minutes_decisions base on base.id=p.id and base.minute_id=p.minute_id
    ) dates on true
    where i.scope='trackable' or (i.scope='mine' and p.owner_id=auth.uid())
  ), searchable as materialized (
    select d.*,replace(translate(lower(concat_ws(' ',d.row_data->>'title',d.row_data->>'description',
      d.row_data->>'discussion_result',d.row_data->>'additional_notes',d.row_data->>'latest_update')),
      'يك','یک'),chr(8204),' ') search_text
    from candidates d
  ), filtered as materialized (
    select distinct on (d.id) d.*
    from searchable d cross join input i
    where (not i.legacy_roots or d.row_data->>'parent_decision_id' is null)
      and (i.unit_id is null or d.responsible_unit_id=i.unit_id)
      and (i.owner_id is null or d.owner_id=i.owner_id)
      and (i.minute_id is null or d.minute_id=i.minute_id)
      and (i.created_from is null or (d.created_at at time zone 'Asia/Tehran')::date >= i.created_from)
      and (i.created_to is null or (d.created_at at time zone 'Asia/Tehran')::date <= i.created_to)
      and (i.due_from is null or d.due_date >= i.due_from)
      and (i.due_to is null or d.due_date <= i.due_to)
      and (i.decision_ids is null or i.decision_ids ? d.id::text)
      and (i.follower_id is null or exists (
        select from public.minutes_decision_updates u
        where u.decision_id=d.id and u.minute_id=d.minute_id
          and u.event_type='followup' and u.created_by_user_id=i.follower_id
      ))
      and (i.query is null
        or strpos(d.search_text,replace(translate(lower(i.query),'يك','یک'),chr(8204),' '))>0
        or (i.legacy_roots and exists (
          select from searchable child where child.row_data->>'parent_decision_id'=d.id::text
            and strpos(child.search_text,replace(translate(lower(i.query),'يك','یک'),chr(8204),' '))>0
        )))
    order by d.id,d.created_at desc nulls last
  ), page as (
    select * from filtered
    order by overdue desc nulls last,due_date asc nulls last,created_at desc nulls last,id
    limit least(1000,greatest(1,coalesce(p_limit,25))) offset greatest(0,coalesce(p_offset,0))
  )
  select jsonb_build_object(
    'total_count',(select count(*) from filtered),
    'rows',coalesce((
      select jsonb_agg(p.row_data || jsonb_build_object(
        'history',case when i.history_types is not null then coalesce((
          select jsonb_agg(jsonb_build_object(
            'id',u.id,'created_at',u.created_at,'event_type',u.event_type,'event_title',u.event_title,
            'created_by_user_id',u.created_by_user_id,'actor_name',coalesce(a.full_name,a.username),
            'previous_status',u.previous_status,'new_status',u.new_status,
            'previous_progress_percent',u.previous_progress_percent,'new_progress_percent',u.new_progress_percent,
            'update_text',u.update_text,'method',u.event_metadata->>'method',
            'next_followup_date',u.event_metadata->>'next_followup_date',
            'followup_result',u.event_metadata->>'result',
            'is_blocking',u.is_blocking,'resolved_at',u.resolved_at) order by u.created_at,u.id)
          from public.minutes_decision_updates u
          left join public.profiles_public a on a.user_id=u.created_by_user_id
          where u.decision_id=p.id and u.minute_id=p.minute_id
            and (i.history_types ? '*' or i.history_types ? u.event_type::text)
        ),'[]'::jsonb) else '[]'::jsonb end)
        order by p.overdue desc nulls last,p.due_date asc nulls last,p.created_at desc nulls last,p.id)
      from page p cross join input i
    ),'[]'::jsonb));
$$;
revoke all on function public.scoped_decision_report_v1(jsonb,integer,integer) from public,anon;
grant execute on function public.scoped_decision_report_v1(jsonb,integer,integer) to authenticated;

-- The obsolete report source had a broader, different scope. Keep its browser
-- signature for mixed-version clients, but give it the same personal boundary.
create or replace function public.search_decisions_report(
  p_filters jsonb default '{}', p_limit integer default 25, p_offset integer default 0
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
begin
  if auth.uid() is null or private.is_current_session_fully_authorized() is not true then
    raise exception 'NOT_AUTHORIZED' using errcode='42501';
  end if;
  return (select jsonb_build_object('total_count', a.result->'total_count',
    'rows', coalesce((select jsonb_agg(r.value || jsonb_build_object(
      'owner_user_id',r.value->'primary_owner_user_id','unit',r.value->'responsible_unit_name_snapshot',
      'progress',r.value->'progress_percent') order by r.ordinality)
      from jsonb_array_elements(a.result->'rows') with ordinality r),'[]'::jsonb))
  from (select public.scoped_decision_report_v1(
    (coalesce(p_filters,'{}'::jsonb)-'history_types')||'{"scope":"mine","legacy_roots":true}'::jsonb,p_limit,p_offset) result) a);
end;
$$;
revoke all on function public.search_decisions_report(jsonb,integer,integer) from public,anon;
grant execute on function public.search_decisions_report(jsonb,integer,integer) to authenticated;
commit;
