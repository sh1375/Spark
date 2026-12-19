-- Run only against an empty disposable PostgreSQL database as postgres.
-- The two established decision RPCs are minimal fixture doubles; real
-- authorization/regression on the complete Spark baseline is still required.
\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create schema auth;
create schema private;
create function private.is_current_session_fully_authorized() returns boolean language sql stable as $$
 select current_setting('report.fixture_full',true)='true'
$$;
grant usage on schema private to authenticated;
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('report.fixture_uid',true),'')::uuid
$$;
grant usage on schema auth to authenticated;
create table public.minutes_decisions (
  id uuid primary key, minute_id uuid, responsible_unit_id uuid,
  primary_owner_user_id uuid, created_at timestamptz, overdue boolean, due_date date,
  title text, description text, status text, priority text, progress_percent int
);
create type public.fixture_decision_getter_row as (
  id uuid, minute_id uuid, responsible_unit_id uuid, primary_owner_user_id uuid,
  updated_at timestamptz, overdue boolean, due_date date, title text, description text,
  status text, priority text, progress_percent int, total_count bigint
);
grant select on public.minutes_decisions to authenticated;
alter table public.minutes_decisions enable row level security;
create policy report_fixture_decision_dates on public.minutes_decisions for select to authenticated
  using (id <> '00000004-0000-0000-0000-000000000001'::uuid);
create table public.minutes_decision_updates (
  id uuid primary key, decision_id uuid, minute_id uuid, created_at timestamptz default now(),
  event_type text, event_title text, created_by_user_id uuid, previous_status text, new_status text,
  previous_progress_percent int, new_progress_percent int, update_text text, event_metadata jsonb,
  is_blocking boolean, resolved_at timestamptz, visible boolean not null default true
);
create table public.profiles_public(user_id uuid, full_name text, username text);
grant select on public.minutes_decision_updates,public.profiles_public to authenticated;
alter table public.minutes_decision_updates enable row level security;
create policy report_fixture_history_select on public.minutes_decision_updates for select to authenticated using (visible);

create function public.get_my_minutes_decisions(p_status text,p_priority text,p_search text,
 p_requires_followup boolean,p_deadline_state text,p_due_from date,p_due_to date,p_limit integer,p_offset integer)
returns setof public.fixture_decision_getter_row language sql stable security definer as $$
 select d.id,d.minute_id,d.responsible_unit_id,d.primary_owner_user_id,d.created_at + interval '10 days',d.overdue,d.due_date,d.title,d.description,d.status,d.priority,d.progress_percent,count(*) over() from public.minutes_decisions d where d.primary_owner_user_id=auth.uid()
 and (p_status is null or d.status=p_status or (p_status='active' and d.status in ('in_progress','planned')))
 and (p_priority is null or d.priority=p_priority)
 and (p_deadline_state is null or d.overdue)
 and (p_due_from is null or d.due_date>=p_due_from)
 and (p_due_to is null or d.due_date<=p_due_to)
 order by d.id limit least(2,p_limit) offset p_offset
$$;
create function public.get_trackable_minutes_decisions(p_search text,p_meeting_id uuid,p_owner_user_id uuid,
 p_responsible_unit_id uuid,p_status text,p_priority text,p_requires_followup boolean,p_has_open_obstacle boolean,
 p_deadline_state text,p_start_from date,p_start_to date,p_due_from date,p_due_to date,p_limit integer,p_offset integer)
returns setof public.fixture_decision_getter_row language sql stable security definer as $$
 select d.id,d.minute_id,d.responsible_unit_id,d.primary_owner_user_id,d.created_at + interval '10 days',d.overdue,d.due_date,d.title,d.description,d.status,d.priority,d.progress_percent,count(*) over() from public.minutes_decisions d
 where (current_setting('report.fixture_manager',true)='true' or d.primary_owner_user_id=auth.uid())
 and (p_status is null or d.status=p_status or (p_status='active' and d.status in ('in_progress','planned')))
 and (p_priority is null or d.priority=p_priority)
 and (p_deadline_state is null or d.overdue)
 order by d.id limit least(2,p_limit) offset p_offset
$$;
-- Represent legacy shape, including its optional defaults and old definer mode.
create function public.search_decisions_report(p_filters jsonb default '{}', p_limit integer default 25,p_offset integer default 0)
returns jsonb language sql stable security definer as $$ select '{}'::jsonb $$;
\ir ../../supabase/migrations/20261219233000_scoped_decision_reports.sql

insert into public.minutes_decisions
select (lpad(n::text,8,'0')||'-0000-0000-0000-000000000001')::uuid,
 '10000000-0000-0000-0000-000000000001',
 (case when n=5 then '30000000-0000-0000-0000-000000000002' else '30000000-0000-0000-0000-000000000001' end)::uuid,
 (case when n=5 then '20000000-0000-0000-0000-000000000002' else '20000000-0000-0000-0000-000000000001' end)::uuid,
 '2026-12-19 21:00:00+00', n=1, '2026-12-25', 'مصوبه '||n, 'توضیحات',
 case when n=6 then 'completed' when n=4 then 'planned' else 'in_progress' end, 'normal',n*10
from generate_series(1,6) n;
insert into public.minutes_decision_updates
 (id,decision_id,minute_id,event_type,created_by_user_id,update_text,visible)
values
 ('40000000-0000-0000-0000-000000000001','00000001-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','followup','20000000-0000-0000-0000-000000000003','visible own follow-up',true),
 ('40000000-0000-0000-0000-000000000002','00000001-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','followup','20000000-0000-0000-0000-000000000004','private',false),
 ('40000000-0000-0000-0000-000000000003','00000005-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','followup','20000000-0000-0000-0000-000000000003','other team',true);

set role authenticated;
select set_config('report.fixture_uid','20000000-0000-0000-0000-000000000001',false);
select set_config('report.fixture_full','true',false);
do $$
declare r jsonb; actual_ids uuid[]; expected_ids uuid[];
begin
  if has_function_privilege('anon','public.scoped_decision_report_v1(jsonb,integer,integer)','EXECUTE') then raise exception 'anonymous grant'; end if;
  r:=public.scoped_decision_report_v1('{"status":"active"}');
  select array_agg((value->>'id')::uuid order by value->>'id') into actual_ids from jsonb_array_elements(r->'rows');
  select array_agg(d.id order by d.id) into expected_ids
   from generate_series(0,2,2) o("offset")
   cross join lateral public.get_my_minutes_decisions('active',null,null,null,null,null,null,20,o."offset") d;
  if (r->>'total_count')::int<>4 or actual_ids is distinct from expected_ids then raise exception 'personal count or exact ID parity: %',r; end if;
  if not exists (
    select from jsonb_array_elements(r->'rows') x
    where x->>'id'='00000004-0000-0000-0000-000000000001' and x->>'created_at' is null
  ) then raise exception 'RLS-hidden registration date exposed or authorized row omitted'; end if;
  r:=public.scoped_decision_report_v1('{"status":"active","unit_id":"30000000-0000-0000-0000-000000000002","decision_ids":["00000005-0000-0000-0000-000000000001"]}');
  if (r->>'total_count')::int<>0 then raise exception 'unrelated personal data'; end if;
  r:=public.scoped_decision_report_v1('{"scope":"trackable","status":"active","unit_id":"30000000-0000-0000-0000-000000000002"}');
  if (r->>'total_count')::int<>0 then raise exception 'trackable scope escalation'; end if;
  perform set_config('report.fixture_manager','true',false);
  r:=public.scoped_decision_report_v1('{"scope":"trackable","status":"active","unit_id":"30000000-0000-0000-0000-000000000002"}');
  if (r->>'total_count')::int<>1 then raise exception 'authorized unit filter'; end if;
  r:=public.search_decisions_report('{"scope":"trackable","unit_id":"30000000-0000-0000-0000-000000000002"}');
  if (r->>'total_count')::int<>0 then raise exception 'legacy report scope escalation'; end if;
  r:=public.scoped_decision_report_v1('{"status":"active","overdue":true,"created_from":"2026-12-20","created_to":"2026-12-20","due_from":"2026-12-25","due_to":"2026-12-25","follower_id":"20000000-0000-0000-0000-000000000003","history_types":["followup"],"decision_ids":["00000001-0000-0000-0000-000000000001","00000005-0000-0000-0000-000000000001"]}');
  if (r->>'total_count')::int<>1 or jsonb_array_length(r->'rows'->0->'history')<>1
    or r->'rows'->0->'history'->0->>'update_text'<>'visible own follow-up' then raise exception 'filter/history mismatch: %',r; end if;
  r:=public.scoped_decision_report_v1('{"status":"active","follower_id":"20000000-0000-0000-0000-000000000004"}');
  if (r->>'total_count')::int<>0 then raise exception 'hidden history used for filtering'; end if;
  r:=public.scoped_decision_report_v1('{"status":"active"}',2,2);
  if (r->>'total_count')::int<>4 or jsonb_array_length(r->'rows')<>2 then raise exception 'pagination mismatch'; end if;
  perform set_config('report.fixture_full','false',false);
  if (public.scoped_decision_report_v1()->>'total_count')::int<>0 then raise exception 'limited session allowed'; end if;
end $$;
reset role;
