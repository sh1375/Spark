-- Transactional integration tests: no SMS/Push job or fixture is committed.
begin;
create temp table series_test_users as select gen_random_uuid() user_id,gen_random_uuid() session_id,n from generate_series(0,1)n;
grant select on series_test_users to authenticated;
insert into auth.users(id,created_at,updated_at,raw_app_meta_data,raw_user_meta_data) select user_id,now(),now(),'{}','{}' from series_test_users;
insert into public.profiles(user_id,full_name,is_admin,account_status,is_active,profile_completion_status,registration_source)
select user_id,'Temporary series fixture '||n,false,'ACTIVE',true,'COMPLETE','imported' from series_test_users;
insert into public.user_preferences(user_id,notifications_enabled) select user_id,false from series_test_users;
insert into auth.sessions(id,user_id,created_at,updated_at,aal) select session_id,user_id,now(),now(),'aal1' from series_test_users;
insert into public.session_security_state(session_id,user_id,auth_epoch,idle_expiry_at,absolute_expiry_at)
select u.session_id,u.user_id,p.auth_epoch,now()+interval '1 hour',now()+interval '2 hours' from series_test_users u join public.profiles p on p.user_id=u.user_id;
insert into private.password_gateway_session_authorizations(session_id,user_id,login_method,identifier_hash,ip_hash,auth_session_created_at)
select session_id,user_id,'email',encode(extensions.digest('series-fixture','sha256'),'hex'),encode(extensions.digest('fixture','sha256'),'hex'),now() from series_test_users;
select set_config('request.jwt.claims',jsonb_build_object('sub',user_id,'session_id',session_id,'role','authenticated','aal','aal1')::text,true) from series_test_users where n=0;

SET LOCAL plpgsql.check_asserts=on;
-- Run only against an isolated Spark test database. No delivery worker is invoked.
update private.recurring_notification_policy set reminder_in_app=true,reminder_sms=true;
do $$
declare
  owner_id uuid := (select user_id from series_test_users where n=0);
  meeting uuid := gen_random_uuid();
  due timestamp := (now() at time zone 'Asia/Tehran') + interval '15 minutes';
begin
  insert into public.meetings(id,user_id,subject,location,representative,phone,request_date,
    start_time,end_time,status,status_type,reminder_minutes)
  values(meeting,owner_id,'Reminder fixture','Room','','',due::date::text,
    to_char(due,'HH24:MI'),to_char(due+interval '30 minutes','HH24:MI'),'archived','scheduled',15);
  perform private.materialize_series_reminders();
  perform private.materialize_series_reminders();
  assert (select count(*)=1 from private.meeting_notification_jobs
    where series_id=meeting and recipient_id=owner_id and event_type='series_reminder'
    and channel='sms' and status='pending'), 'one pending SMS per single meeting';
  assert (select count(*)=1 from public.notifications where user_id=owner_id
    and event_key like 'series-reminder:'||meeting::text||':%:in_app'), 'one in-app reminder';
  assert not has_function_privilege('authenticated','public._sync_minutes_decisions(uuid,jsonb,uuid[])','execute');
  assert not has_table_privilege('authenticated','private.decision_reader_units','update');
end $$;
rollback;
