-- Run after 80003 migration. Synthetic users and sessions only; rollback all changes.
\set ON_ERROR_STOP on
begin;
create temp table realtime_guard_test_users as select gen_random_uuid() user_id, gen_random_uuid() session_id,n from generate_series(1,2)n;
grant select on realtime_guard_test_users to authenticated;
insert into auth.users(id,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
select user_id,now(),now(),'{}','{}' from realtime_guard_test_users;
insert into public.profiles(user_id,full_name,is_admin,account_status,is_active,profile_completion_status,registration_source)
select user_id,'Temporary Realtime authorization fixture',false,'ACTIVE',true,'COMPLETE','imported' from realtime_guard_test_users
on conflict (user_id) do update set full_name=excluded.full_name,is_admin=excluded.is_admin,
  account_status=excluded.account_status,is_active=excluded.is_active,
  profile_completion_status=excluded.profile_completion_status,registration_source=excluded.registration_source;
insert into auth.sessions(id,user_id,created_at,updated_at,aal)
select session_id,user_id,now(),now(),'aal1' from realtime_guard_test_users;
insert into public.session_security_state(session_id,user_id,auth_epoch,idle_expiry_at,absolute_expiry_at)
select s.session_id,s.user_id,p.auth_epoch,now()+interval '1 hour',now()+interval '2 hours'
from realtime_guard_test_users s join public.profiles p on p.user_id=s.user_id;
insert into private.password_gateway_session_authorizations(session_id,user_id,login_method,identifier_hash,ip_hash,auth_session_created_at)
select session_id,user_id,'email',encode(extensions.digest('realtime-guard-fixture','sha256'),'hex'),encode(extensions.digest('realtime-guard-test-ip','sha256'),'hex'),now()
from realtime_guard_test_users on conflict do nothing;

set local plpgsql.check_asserts=on;
do $$
declare v_fn oid:='public.spark_realtime_authorize_v1()'::regprocedure;
begin
 assert exists(select 1 from pg_proc where oid=v_fn and proowner='postgres'::regrole and not prosecdef and prorettype='jsonb'::regtype),'RPC signature or invoker rights unexpected';
 assert has_function_privilege('authenticated',v_fn,'EXECUTE'),'authenticated missing RPC';
 assert not has_function_privilege('anon',v_fn,'EXECUTE'),'anon executing RPC';
 assert not has_function_privilege('service_role',v_fn,'EXECUTE'),'service_role executing RPC';
end $$;
select set_config('request.jwt.claims',jsonb_build_object('sub',user_id,'session_id',session_id,'role','authenticated','aal','aal1')::text,true) from realtime_guard_test_users where n=1;
set local role authenticated;
do $$
declare r jsonb;
begin
 assert private.is_current_session_fully_authorized(),'canonical fixture not fully authorized';
 r:=public.spark_realtime_authorize_v1();
 assert r->>'has_session'='true' and r->>'access_level'='FULL','guard RPC denies authorized session';
 assert r->>'user_id'=(select user_id::text from realtime_guard_test_users where n=1),'guard user mismatch';
 assert r->>'session_id'=(select session_id::text from realtime_guard_test_users where n=1),'guard session mismatch';
end $$;
reset role;
delete from auth.sessions where id=(select session_id from realtime_guard_test_users where n=1);
set local role authenticated;
do $$
declare r jsonb;
begin
 r:=public.spark_realtime_authorize_v1();
 assert r->>'has_session'='false' and r->>'access_level'='BLOCKED','guard accepted revoked native session';
end $$;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',user_id,'session_id',session_id,'role','authenticated','aal','aal1')::text,true) from realtime_guard_test_users where n=2;
set local role authenticated;
do $$
declare r jsonb;
begin
 assert private.is_current_session_fully_authorized(),'healthy peer fixture not authorized';
 r:=public.spark_realtime_authorize_v1();
 assert r->>'has_session'='true' and r->>'access_level'='FULL','guard denies unaffected peer';
 assert r->>'user_id'=(select user_id::text from realtime_guard_test_users where n=2),'peer user mismatch';
 assert r->>'session_id'=(select session_id::text from realtime_guard_test_users where n=2),'peer session mismatch';
end $$;
reset role;
rollback;
select 'REALTIME_CANONICAL_FULL_RPC_PASS' as result;
