-- Run after migration. Synthetic users and messages only, rolled back.
\set ON_ERROR_STOP on
begin;
create temp table monitor_test_users as select gen_random_uuid() user_id, gen_random_uuid() session_id,n from generate_series(1,3)n;
grant select on monitor_test_users to authenticated;
insert into auth.users(id,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
select user_id,now(),now(),'{}','{}' from monitor_test_users;
insert into public.profiles(user_id,full_name,is_admin,account_status,is_active,profile_completion_status,registration_source)
select user_id,'Temporary monitor preview fixture',n=3,'ACTIVE',true,'COMPLETE','imported' from monitor_test_users
on conflict (user_id) do update set full_name=excluded.full_name,is_admin=excluded.is_admin,
  account_status=excluded.account_status,is_active=excluded.is_active,
  profile_completion_status=excluded.profile_completion_status,registration_source=excluded.registration_source;
insert into auth.sessions(id,user_id,created_at,updated_at,aal)
select session_id,user_id,now(),now(),'aal1' from monitor_test_users;
insert into public.session_security_state(session_id,user_id,auth_epoch,idle_expiry_at,absolute_expiry_at)
select s.session_id,s.user_id,p.auth_epoch,now()+interval '1 hour',now()+interval '2 hours'
from monitor_test_users s join public.profiles p on p.user_id=s.user_id;
insert into private.password_gateway_session_authorizations(session_id,user_id,login_method,identifier_hash,ip_hash,auth_session_created_at)
select session_id,user_id,'email',encode(extensions.digest('monitor-preview-fixture','sha256'),'hex'),encode(extensions.digest('monitor-test-ip','sha256'),'hex'),now()
from monitor_test_users on conflict do nothing;
create temp table monitor_test_dialog as select gen_random_uuid() conversation_id,gen_random_uuid() channel_id;
grant select on monitor_test_dialog to authenticated;
insert into public.chat_conversations(id,participant_a,participant_b,created_by)
select d.conversation_id,a.user_id,b.user_id,a.user_id from monitor_test_dialog d, monitor_test_users a,monitor_test_users b where a.n=1 and b.n=2;
insert into public.channels(id,name,type,created_by)
select d.channel_id,'Temporary monitoring fixture','group',u.user_id from monitor_test_dialog d,monitor_test_users u where u.n=1;
insert into public.channel_members(channel_id,user_id,role)
select d.channel_id,u.user_id,'member' from monitor_test_dialog d,monitor_test_users u where u.n=2;
insert into public.chat_messages(conversation_id,sender_id,body,message_type)
select d.conversation_id,u.user_id,'synthetic confidential marker','confidential' from monitor_test_dialog d,monitor_test_users u where u.n=1;
insert into public.channel_messages(channel_id,sender_id,body,message_type)
select d.channel_id,u.user_id,'synthetic confidential marker','confidential' from monitor_test_dialog d,monitor_test_users u where u.n=1;
insert into public.chat_messages(conversation_id,sender_id,body,message_type)
select d.conversation_id,u.user_id,'synthetic ordinary marker','normal' from monitor_test_dialog d,monitor_test_users u where u.n=1;
insert into public.channel_messages(channel_id,sender_id,body,message_type)
select d.channel_id,u.user_id,'synthetic ordinary marker','normal' from monitor_test_dialog d,monitor_test_users u where u.n=1;
select set_config('request.jwt.claims',jsonb_build_object('sub',user_id,'session_id',session_id,'role','authenticated','aal','aal1')::text,true) from monitor_test_users where n=2;
set local role authenticated;
do $$ begin
  assert private.is_current_session_fully_authorized(),'fixture session not authorized';
  assert exists(select 1 from public.chat_messages where conversation_id=(select conversation_id from monitor_test_dialog) and body='synthetic confidential marker'),'participant lost chat message';
  assert exists(select 1 from public.channel_messages where channel_id=(select channel_id from monitor_test_dialog) and body='synthetic confidential marker'),'member lost channel message';
  assert exists(select 1 from public.spark_monitor_chat_preview_v1((select conversation_id from monitor_test_dialog)) where message_type='confidential' and body is null),'chat preview not masked';
  assert exists(select 1 from public.spark_monitor_channel_preview_v1((select channel_id from monitor_test_dialog)) where message_type='confidential' and body is null),'channel preview not masked';
end $$;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',user_id,'session_id',session_id,'role','authenticated','aal','aal1')::text,true) from monitor_test_users where n=3;
set local role authenticated;
do $$ begin
  assert private.current_user_has_permission_v1('config_modules.monitoring'),'admin fixture lacks monitor permission';
  assert not exists(select 1 from public.chat_messages where conversation_id=(select conversation_id from monitor_test_dialog) and body='synthetic confidential marker'),'nonmember monitoring admin read confidential chat directly';
  assert not exists(select 1 from public.channel_messages where channel_id=(select channel_id from monitor_test_dialog) and body='synthetic confidential marker'),'nonmember monitoring admin read confidential group directly';
  assert exists(select 1 from public.spark_monitor_chat_preview_v1((select conversation_id from monitor_test_dialog)) where body='synthetic ordinary marker'),'monitoring admin lost ordinary chat preview';
  assert exists(select 1 from public.spark_monitor_channel_preview_v1((select channel_id from monitor_test_dialog)) where body='synthetic ordinary marker'),'monitoring admin lost ordinary group preview';
  assert not exists(select 1 from public.spark_monitor_chat_preview_v1((select conversation_id from monitor_test_dialog)) where body='synthetic confidential marker'),'outsider saw chat body';
  assert not exists(select 1 from public.spark_monitor_channel_preview_v1((select channel_id from monitor_test_dialog)) where body='synthetic confidential marker'),'outsider saw group body';
end $$;
reset role;
rollback;
select 'MONITOR_PREVIEW_MASK_PASS' as result;
