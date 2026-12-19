-- psql -f tests/minutes/approvalInboxRuntime.sql against an EMPTY database.
\set ON_ERROR_STOP on
\ir fixtures/approvalInboxBase.sql
\ir ../../supabase/migrations/20261220010000_minutes_role_approval_inbox.sql

do $$
declare
  minute constant uuid := '10000000-0000-0000-0000-000000000001';
  system_minute constant uuid := '10000000-0000-0000-0000-000000000002';
  secretary constant uuid := '20000000-0000-0000-0000-000000000001';
  chair constant uuid := '20000000-0000-0000-0000-000000000002';
  outsider constant uuid := '20000000-0000-0000-0000-000000000003';
  sender constant uuid := '20000000-0000-0000-0000-000000000004';
  signer constant uuid := '20000000-0000-0000-0000-000000000005';
  delegate constant uuid := '20000000-0000-0000-0000-000000000006';
  version timestamptz;
  current_version timestamptz;
  row_data jsonb;
  res jsonb;
begin
  if has_function_privilege('anon','public.my_pending_minutes_v2(uuid)','EXECUTE')
    or has_function_privilege('anon','public.minutes_inbox_step_v2(uuid,int,timestamptz,text)','EXECUTE')
    or has_function_privilege('authenticated','public.confirm_and_publish_minutes_by_chair_before_inbox(uuid,timestamptz)','EXECUTE')
    or has_table_privilege('authenticated','private.minutes_chair_publication_ready','INSERT')
  then raise exception 'Unexpected execution grant'; end if;

  insert into public.profiles values (secretary,'Secretary'),(chair,'Chair'),(sender,'Actual sender'),(signer,'Signer');
  insert into public.minutes(id,revision_number,official_number,meeting_title_snapshot,meeting_date_snapshot,approval_mode,
    status,submitted_at,updated_at,created_by_user_id,secretary_user_id,chair_user_id)
  values(minute,1,'125','Synthetic in-person',current_date,'in_person','pending_approval',now(),now(),outsider,secretary,chair),
   (system_minute,2,null,'Synthetic system',current_date,'system','pending_approval',now(),now(),sender,secretary,chair);
  insert into public.minutes_audit_log(minute_id,actor_user_id,action,entity_type,entity_id,revision_number)
    values(minute,sender,'minute_submitted','minute',minute,1);
  insert into public.minutes_approvals values
    ('30000000-0000-0000-0000-000000000001',system_minute,1,'pending',outsider,null),
    ('30000000-0000-0000-0000-000000000002',system_minute,2,'pending',signer,delegate);
  select updated_at into version from public.minutes where id=minute;

  perform set_config('spark.fixture_actor',secretary::text,true);
  perform set_config('spark.fixture_approval_permission','true',true);
  perform set_config('spark.fixture_full','false',true);
  if public.my_pending_minutes_v2()<>'[]'::jsonb then raise exception 'Limited session saw inbox'; end if;
  perform set_config('spark.fixture_full','true',true);
  perform set_config('spark.fixture_approval_permission','false',true);
  if public.my_pending_minutes_v2()<>'[]'::jsonb
    or public.minutes_inbox_step_v2(minute,1,version,'secretary')->>'error_code'<>'MINUTES_NO_PERMISSION'
    then raise exception 'Assigned user without approval permission was allowed'; end if;
  perform set_config('spark.fixture_approval_permission','true',true);
  row_data:=public.my_pending_minutes_v2()->0;
  if public.my_pending_minutes_count_v2()<>1 or row_data->>'stage'<>'secretary'
    or row_data->>'sender_name'<>'Actual sender' or row_data->>'minute_number'<>'125' then
    raise exception 'Secretary card, sender, number or counters wrong';
  end if;
  perform set_config('spark.fixture_actor',delegate::text,true);
  row_data:=public.my_pending_minutes_v2()->0;
  if public.my_pending_minutes_count_v2()<>1 or row_data->>'stage'<>'signatory' or row_data->>'is_delegate'<>'true'
    then raise exception 'Delegate row absent'; end if;
  perform set_config('spark.fixture_actor',outsider::text,true);
  if public.my_pending_minutes_v2()<>'[]'::jsonb then raise exception 'Outsider/stale revision visible'; end if;
  res:=public.minutes_inbox_step_v2(minute,1,version,'secretary');
  if res->>'error_code'<>'MINUTES_NO_PERMISSION' then raise exception 'Actor guard wrong'; end if;
  perform set_config('spark.fixture_actor',chair::text,true);
  if public.my_pending_minutes_v2()<>'[]'::jsonb then raise exception 'Chair visible before secretary'; end if;

  perform set_config('spark.fixture_actor',secretary::text,true);
  res:=public.minutes_inbox_step_v2(minute,1,version,'secretary');
  if res->>'success'<>'true' then raise exception 'Secretary could not approve'; end if;
  if public.my_pending_minutes_v2()<>'[]'::jsonb then raise exception 'Completed secretary card remained'; end if;
  perform set_config('spark.fixture_actor',chair::text,true);
  row_data:=public.my_pending_minutes_v2()->0;
  if row_data->>'stage'<>'chair' then raise exception 'Chair did not receive case'; end if;
  current_version:=(row_data->>'updated_at')::timestamptz;
  res:=public.confirm_and_publish_minutes_by_chair(minute,current_version);
  if res->>'error_code'<>'MINUTES_INVALID_STAGE' then raise exception 'Old entry point did not preserve stage order'; end if;
  res:=public.minutes_inbox_step_v2(minute,1,current_version,'chair');
  if res->>'success'<>'true' then raise exception 'Chair could not approve'; end if;
  row_data:=public.my_pending_minutes_v2()->0;
  if row_data->>'stage'<>'publish' or exists(select from public.minutes where id=minute and published_at is not null)
    then raise exception 'Chair approval did not remain unpublished'; end if;
  res:=public.minutes_inbox_step_v2(minute,1,current_version,'chair');
  if res->>'success'<>'false' then raise exception 'Stale duplicate was accepted'; end if;
  update public.minutes set updated_at=clock_timestamp() where id=minute;
  row_data:=public.my_pending_minutes_v2()->0;
  if row_data->>'stage'<>'chair' then raise exception 'Edited document did not invalidate confirmation'; end if;
  current_version:=(row_data->>'updated_at')::timestamptz;
  res:=public.minutes_inbox_step_v2(minute,1,current_version,'chair');
  if res->>'success'<>'true' then raise exception 'Chair could not reapprove edited version'; end if;
  row_data:=public.my_pending_minutes_v2()->0;
  res:=public.minutes_inbox_step_v2(minute,1,(row_data->>'updated_at')::timestamptz,'publish');
  if res->>'success'<>'true' then raise exception 'Publish failed'; end if;
  if public.my_pending_minutes_v2()<>'[]'::jsonb then raise exception 'Published case remained in inbox'; end if;
  if (select count(*) from public.minutes_audit_log where minute_id=minute and action in
    ('minute_submitted','secretary_confirmed','chair_confirmed','minute_published'))<>4
    or (select count(*) from public.minutes_audit_log where minute_id=minute and action='chair_ready_to_publish')<>2
    then raise exception 'Audit trail missing or duplicated'; end if;
  update public.minutes_approvals set status='approved' where minute_id=system_minute and revision_number=2;
  update public.minutes set status='approved' where id=system_minute;
  perform set_config('spark.fixture_actor',secretary::text,true);
  if (public.my_pending_minutes_v2()->0->>'stage')<>'secretary'
    then raise exception 'System flow did not progress after signatures'; end if;
end
$$;
