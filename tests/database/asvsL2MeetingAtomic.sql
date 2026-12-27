-- Isolated synthetic PostgreSQL fixture only; rollback all objects/data.
begin;
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create schema private;
create schema extensions;
create extension pgcrypto schema extensions;
create function auth.uid() returns uuid language sql stable as $$
select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create function private.is_current_session_fully_authorized() returns boolean language sql stable as $$
select coalesce(current_setting('spark.test_full',true),'')='yes' $$;
grant usage on schema auth,private,extensions to authenticated;
create table public.meetings(id uuid primary key default gen_random_uuid(),user_id uuid not null,subject text not null,repeat_type text default 'none');
create table public.participants(meeting_id uuid references public.meetings(id),name text check(name<>'FAIL'));
create table public.agenda_log(meeting_id uuid references public.meetings(id),items jsonb);
alter table public.meetings enable row level security;
create policy own_meetings on public.meetings to authenticated using(user_id=auth.uid()) with check(user_id=auth.uid());
grant select,insert on public.meetings, public.participants, public.agenda_log to authenticated;
create function public.sync_linked_meeting_agenda_v1(p_meeting_id uuid,p_items jsonb) returns integer language plpgsql security invoker as $$
begin
  if exists(select 1 from jsonb_array_elements(p_items) x where x->>'title'='FAIL') then raise exception 'SYNTHETIC_AGENDA_ERROR'; end if;
  insert into public.agenda_log values(p_meeting_id,p_items);
  return jsonb_array_length(p_items);
end $$;
create function public.create_meeting_series(p_operation_id uuid,p_records jsonb,p_agenda jsonb,p_pattern text) returns uuid[] language plpgsql security invoker as $$
declare v_ids uuid[]; v_id uuid; r jsonb;
begin
  for r in select value from jsonb_array_elements(p_records) loop
    insert into public.meetings(user_id,subject,repeat_type) values((r->>'user_id')::uuid,r->>'subject','weekly') returning id into v_id;
    v_ids:=array_append(v_ids,v_id);
    insert into public.agenda_log values(v_id,p_agenda);
  end loop;
  return v_ids;
end $$;
\ir ../../supabase/migrations/20261227150000_asvs_l2_atomic_meeting_create.sql
set local role authenticated;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('spark.test_full','yes',true);
do $$
declare
  rec jsonb := '[{"user_id":"11111111-1111-4111-8111-111111111111","subject":"Synthetic","repeat_type":"none"}]';
  op uuid := '22222222-2222-4222-8222-222222222222';
  ids uuid[];
  replay uuid[];
  old_count bigint;
begin
  ids:=public.spark_commit_meeting_v1(op,rec,'["Participant"]','[{"title":"Agenda"}]','',false);
  if cardinality(ids)<>1 then raise exception 'wrong result'; end if;
  replay:=public.spark_commit_meeting_v1(op,rec,'["Participant"]','[{"title":"Agenda"}]','',false);
  if ids<>replay or (select count(*) from public.meetings)<>1 then raise exception 'retry duplicate'; end if;
  begin
    perform public.spark_commit_meeting_v1(op,rec,'["Other"]','[]','',false);
    raise exception 'changed request accepted';
  exception when unique_violation then null; end;
  old_count:=(select count(*) from public.meetings);
  begin
    perform public.spark_commit_meeting_v1(gen_random_uuid(),rec,'["FAIL"]','[]','',false);
    raise exception 'participant failure accepted';
  exception when check_violation then null; end;
  if (select count(*) from public.meetings)<>old_count then raise exception 'partial meeting after participant failure'; end if;
  -- Trigger linked branch specifically and prove series+agenda rollback.
  begin
    perform public.spark_commit_meeting_v1(gen_random_uuid(),rec,'[]','[{"title":"FAIL","source_decision_id":"33333333-3333-4333-8333-333333333333"}]','weekly',true);
    raise exception 'failed linked agenda accepted';
  exception when others then
    if sqlerrm<>'SYNTHETIC_AGENDA_ERROR' then raise; end if;
  end;
  if (select count(*) from public.meetings)<>old_count then raise exception 'partial series'; end if;
  begin
    perform public.spark_commit_meeting_v1(gen_random_uuid(),'[{"user_id":"33333333-3333-4333-8333-333333333333","subject":"Other"}]','[]','[]','',false);
    raise exception 'other owner accepted';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
