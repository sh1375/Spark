-- Run BEFORE migration. All fixtures and migration DDL roll back.
\set ON_ERROR_STOP on
begin;
create temp table preview_original_functions as
select oid,proowner,proacl::text acl,proconfig::text config,prosecdef,pg_get_functiondef(oid) definition
from pg_proc where oid in ('public.ch_update_channel_last_message()'::regprocedure,'public.update_channel_last_message()'::regprocedure,'public.update_conversation_last_message()'::regprocedure);
create temp table preview_users as select gen_random_uuid() id,n from generate_series(1,3)n;
insert into auth.users(id,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
select id,now(),now(),'{}','{}' from preview_users;
insert into public.profiles(user_id,full_name,account_status,is_active,profile_completion_status,registration_source)
select id,'Temporary confidentiality preview fixture','ACTIVE',true,'COMPLETE','imported' from preview_users
on conflict (user_id) do update set full_name=excluded.full_name,
  account_status=excluded.account_status,is_active=excluded.is_active,
  profile_completion_status=excluded.profile_completion_status,registration_source=excluded.registration_source;
create temp table preview_scopes as select gen_random_uuid() conversation_id,gen_random_uuid() channel_id,n from generate_series(1,2)n;
insert into public.chat_conversations(id,participant_a,participant_b,created_by)
select d.conversation_id,a.id,b.id,a.id from preview_scopes d,preview_users a,preview_users b where a.n=1 and b.n=d.n+1;
insert into public.channels(id,name,type,created_by)
select d.channel_id,'Temporary preview fixture','group',u.id from preview_scopes d,preview_users u where u.n=1;
-- Existing production trigger writes raw previews, simulated before patch.
insert into public.chat_messages(conversation_id,sender_id,body,message_type,created_at)
select d.conversation_id,u.id,'synthetic secret preexisting','confidential', now()-interval '10 minutes'
from preview_scopes d,preview_users u where u.n=1 and d.n=1;
insert into public.chat_messages(conversation_id,sender_id,body,message_type,created_at)
select d.conversation_id,u.id,'synthetic ordinary preexisting','normal', now()-interval '10 minutes'
from preview_scopes d,preview_users u where u.n=1 and d.n=2;
insert into public.channel_messages(channel_id,sender_id,body,message_type,created_at)
select d.channel_id,u.id,'synthetic secret preexisting','confidential', now()-interval '10 minutes'
from preview_scopes d,preview_users u where u.n=1 and d.n=1;
insert into public.channel_messages(channel_id,sender_id,body,message_type,created_at)
select d.channel_id,u.id,'synthetic ordinary preexisting','normal', now()-interval '10 minutes'
from preview_scopes d,preview_users u where u.n=1 and d.n=2;

\ir ../../supabase/migrations/20261225120000_confidential_derived_previews.sql

do $$ begin
  assert exists(select 1 from public.chat_conversations where id=(select conversation_id from preview_scopes where n=1) and last_message_text='پیام محرمانه'),'existing confidential chat preview not masked';
  assert exists(select 1 from public.channels where id=(select channel_id from preview_scopes where n=1) and last_message_preview='پیام محرمانه'),'existing confidential channel preview not masked';
  assert exists(select 1 from public.chat_conversations where id=(select conversation_id from preview_scopes where n=2) and last_message_text='synthetic ordinary preexisting'),'existing normal chat preview changed';
  assert exists(select 1 from public.channels where id=(select channel_id from preview_scopes where n=2) and last_message_preview='synthetic ordinary preexisting'),'existing normal channel preview changed';
  assert exists(select 1 from public.chat_messages where conversation_id=(select conversation_id from preview_scopes where n=1) and body='synthetic secret preexisting'),'actual chat body altered';
  assert exists(select 1 from public.channel_messages where channel_id=(select channel_id from preview_scopes where n=1) and body='synthetic secret preexisting'),'actual channel body altered';
  assert not exists(select 1 from preview_original_functions b left join pg_proc p on b.oid=p.oid where p.oid is null or p.proowner is distinct from b.proowner or p.proacl::text is distinct from b.acl or p.proconfig::text is distinct from b.config or p.prosecdef is distinct from b.prosecdef),'original trigger function metadata altered';
end $$;

-- New ordinary message, then reclassification of the current most recent.
insert into public.chat_messages(conversation_id,sender_id,body,message_type,created_at)
select d.conversation_id,u.id,'synthetic normal new','normal',now()-interval '5 minutes'
from preview_scopes d,preview_users u where d.n=1 and u.n=1;
insert into public.channel_messages(channel_id,sender_id,body,message_type,created_at)
select d.channel_id,u.id,'synthetic normal new','normal',now()-interval '5 minutes'
from preview_scopes d,preview_users u where d.n=1 and u.n=1;
do $$ begin
  assert (select last_message_text from public.chat_conversations where id=(select conversation_id from preview_scopes where n=1))='synthetic normal new','normal chat insertion broken';
  assert (select last_message_preview from public.channels where id=(select channel_id from preview_scopes where n=1))='synthetic normal new','normal channel insertion broken';
end $$;
update public.chat_messages set message_type='confidential'
where conversation_id=(select conversation_id from preview_scopes where n=1) and body='synthetic normal new';
update public.channel_messages set message_type='confidential'
where channel_id=(select channel_id from preview_scopes where n=1) and body='synthetic normal new';
do $$ begin
  assert (select last_message_text from public.chat_conversations where id=(select conversation_id from preview_scopes where n=1))='پیام محرمانه','chat reclassification preview not masked';
  assert (select last_message_preview from public.channels where id=(select channel_id from preview_scopes where n=1))='پیام محرمانه','channel reclassification preview not masked';
end $$;

-- New confidential messages.
insert into public.chat_messages(conversation_id,sender_id,body,message_type,created_at)
select d.conversation_id,u.id,'synthetic secret new','confidential',now() 
from preview_scopes d,preview_users u where d.n=1 and u.n=1;
insert into public.channel_messages(channel_id,sender_id,body,message_type,created_at)
select d.channel_id,u.id,'synthetic secret new','confidential',now() 
from preview_scopes d,preview_users u where d.n=1 and u.n=1;
do $$ begin
  assert (select last_message_text from public.chat_conversations where id=(select conversation_id from preview_scopes where n=1))='پیام محرمانه','new confidential chat preview not masked';
  assert (select last_message_preview from public.channels where id=(select channel_id from preview_scopes where n=1))='پیام محرمانه','new confidential channel preview not masked';
  assert exists(select 1 from public.chat_messages where conversation_id=(select conversation_id from preview_scopes where n=1) and body='synthetic secret new'),'new chat body altered';
  assert exists(select 1 from public.channel_messages where channel_id=(select channel_id from preview_scopes where n=1) and body='synthetic secret new'),'new channel body altered';
end $$;
rollback;
select 'CONFIDENTIAL_DERIVED_PREVIEWS_ROLLBACK_PASS' as result;
