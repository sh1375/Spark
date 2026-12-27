-- Atomic create (single meeting or recurring series), participants and agenda.
-- Invoker rights preserve all existing meeting/table RLS and ACL, while the
-- existing series and agenda RPCs retain their own FULL/authorization checks.
create table if not exists private.spark_meeting_operation_v1 (
  owner_id uuid not null,
  operation_id uuid not null,
  request_hash text not null check (length(request_hash)=64),
  result_ids uuid[] not null default array[]::uuid[],
  created_at timestamptz not null default clock_timestamp(),
  primary key (owner_id, operation_id)
);
alter table private.spark_meeting_operation_v1 enable row level security;
revoke all on private.spark_meeting_operation_v1 from public, anon, authenticated, service_role;
grant select on private.spark_meeting_operation_v1 to authenticated;
grant insert(owner_id,operation_id,request_hash) on private.spark_meeting_operation_v1 to authenticated;
grant update(result_ids) on private.spark_meeting_operation_v1 to authenticated;
drop policy if exists spark_meeting_operation_own_v1 on private.spark_meeting_operation_v1;
create policy spark_meeting_operation_own_v1 on private.spark_meeting_operation_v1 to authenticated
using (owner_id=auth.uid() and private.is_current_session_fully_authorized())
with check (owner_id=auth.uid() and private.is_current_session_fully_authorized());

create or replace function public.spark_commit_meeting_v1(
  p_operation_id uuid,
  p_records jsonb,
  p_participants jsonb,
  p_items jsonb,
  p_pattern text,
  p_series boolean
) returns uuid[]
language plpgsql security invoker
set search_path = ''
as $$
declare
  v_owner uuid := auth.uid();
  v_hash text;
  v_receipt private.spark_meeting_operation_v1%rowtype;
  v_record jsonb;
  v_id uuid;
  v_ids uuid[];
  v_manual jsonb;
  v_cols text;
  v_select text;
  v_allowed constant text[] := array[
    'subject','request_date','request_jalaali_date','request_duration','duration',
    'location','representative','phone','notes','priority','status','status_type',
    'user_id','notify_users','participant_user_ids','external_participants','external_informees',
    'repeat_type','repeat_interval','repeat_end_date','repeat_weekday','reminder_minutes',
    'send_sms','meeting_manager','calendar_id','start_time','end_time','members_only','is_online'
  ];
begin
  if v_owner is null or not private.is_current_session_fully_authorized() then
    raise exception 'FORBIDDEN' using errcode='42501';
  end if;
  if p_operation_id is null or p_series is null
    or p_records is null or jsonb_typeof(p_records)<>'array'
    or p_participants is null or jsonb_typeof(p_participants)<>'array'
    or p_items is null or jsonb_typeof(p_items)<>'array' then
    raise exception 'INVALID_MEETING_PAYLOAD' using errcode='22023';
  end if;
  if jsonb_array_length(p_records) not between 1 and 600
    or jsonb_array_length(p_items)>100 or jsonb_array_length(p_participants)>600
    or length(coalesce(p_pattern,''))>200
    or octet_length(p_records::text)+octet_length(p_items::text)+octet_length(p_participants::text)>4194304
    or (not p_series and jsonb_array_length(p_records)<>1)
    or (p_series and jsonb_array_length(p_participants)<>0) then
    raise exception 'MEETING_PAYLOAD_LIMIT' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_records) as a(value)
              where jsonb_typeof(value)<>'object' or value->>'user_id' is distinct from v_owner::text) then
    raise exception 'INVALID_MEETING_OWNER' using errcode='42501';
  end if;
  if exists(select 1 from jsonb_array_elements(p_participants) as a(value)
              where jsonb_typeof(value)<>'string' or length(btrim(value#>>'{}')) not between 1 and 512) then
    raise exception 'INVALID_PARTICIPANT' using errcode='22023';
  end if;
  v_hash:=encode(extensions.digest(jsonb_build_array(p_records,p_participants,p_items,p_pattern,p_series)::text,'sha256'),'hex');
  insert into private.spark_meeting_operation_v1(owner_id,operation_id,request_hash)
    values(v_owner,p_operation_id,v_hash) on conflict do nothing;
  select * into strict v_receipt from private.spark_meeting_operation_v1
    where owner_id=v_owner and operation_id=p_operation_id for update;
  if v_receipt.request_hash<>v_hash then
    raise exception 'OPERATION_CONFLICT' using errcode='23505';
  end if;
  if cardinality(v_receipt.result_ids)>0 then
    -- Do not return or modify another user's row even if a private receipt were tampered with.
    if exists(select 1 from unnest(v_receipt.result_ids) as u(id)
      where not exists(select 1 from public.meetings m where m.id=u.id and m.user_id=v_owner)) then
      raise exception 'MEETING_RESULT_NOT_AVAILABLE' using errcode='42501';
    end if;
    return v_receipt.result_ids;
  end if;
  if p_series then
    select coalesce(jsonb_agg(a.value order by a.ord),'[]'::jsonb) into v_manual
      from jsonb_array_elements(p_items) with ordinality as a(value,ord)
      where coalesce(a.value->>'source_decision_id','')='';
    v_ids:=public.create_meeting_series(p_operation_id,p_records,v_manual,coalesce(p_pattern,''));
    if coalesce(cardinality(v_ids),0)=0 then
      raise exception 'MEETING_CREATE_FAILED';
    end if;
    if exists(select 1 from jsonb_array_elements(p_items) as a(value)
              where coalesce(value->>'source_decision_id','')<>'') then
      perform public.sync_linked_meeting_agenda_v1(v_ids[1],p_items);
    end if;
  else
    v_record:=p_records->0;
    if coalesce(v_record->>'repeat_type','none')<>'none' then raise exception 'INVALID_REPEAT_TYPE'; end if;
    if exists(select 1 from jsonb_object_keys(v_record) as a(key) where not (key=any(v_allowed))) then
      raise exception 'UNKNOWN_MEETING_FIELD' using errcode='22023';
    end if;
    -- Column identifiers come only from the fixed allowlist; values are bound
    -- as JSONB. Unspecified fields retain their database defaults.
    select string_agg(format('%I',key),',' order by key),string_agg(format('r.%I',key),',' order by key)
      into v_cols,v_select from jsonb_object_keys(v_record) as a(key);
    execute format('insert into public.meetings(%s) select %s from jsonb_populate_record(null::public.meetings,$1) r returning id',v_cols,v_select)
      into v_id using v_record;
    if v_id is null then raise exception 'MEETING_CREATE_FAILED'; end if;
    insert into public.participants(meeting_id,name)
      select v_id, value#>>'{}' from jsonb_array_elements(p_participants) as a(value);
    if jsonb_array_length(p_items)>0 then
      perform public.sync_linked_meeting_agenda_v1(v_id,p_items);
    end if;
    v_ids:=array[v_id];
  end if;
  update private.spark_meeting_operation_v1 set result_ids=v_ids
    where owner_id=v_owner and operation_id=p_operation_id;
  return v_ids;
end $$;
revoke all on function public.spark_commit_meeting_v1(uuid,jsonb,jsonb,jsonb,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.spark_commit_meeting_v1(uuid,jsonb,jsonb,jsonb,text,boolean) to authenticated;
notify pgrst,'reload schema';
