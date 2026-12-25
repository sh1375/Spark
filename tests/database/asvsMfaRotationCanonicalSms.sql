-- ASVS 7.2.4 canonical SMS MFA session-rotation probe.
-- Synthetic generated UUIDs only. All fixture writes roll back, no OTP or real JWT.
-- The two sessions share one synthetic user, proving the grant is session-bound.
\set ON_ERROR_STOP on
begin;
set local statement_timeout='30s';
set local lock_timeout='5s';
set local plpgsql.check_asserts=on;
create temp table mfa_rotation_user AS SELECT gen_random_uuid() user_id;
create temp table mfa_rotation_sessions AS
 SELECT n,u.user_id,gen_random_uuid() session_id FROM mfa_rotation_user u CROSS JOIN generate_series(1,2)n;
grant select on mfa_rotation_user,mfa_rotation_sessions to authenticated;
DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM auth.users WHERE id=(SELECT user_id FROM mfa_rotation_user))
 OR EXISTS(SELECT 1 FROM auth.sessions WHERE id IN (SELECT session_id FROM mfa_rotation_sessions))
 THEN RAISE EXCEPTION 'Fixture identifier collision'; END IF;
 IF to_regprocedure('public.get_my_auth_access_state_v3()') IS NULL
 OR to_regprocedure('public.spark_realtime_authorize_v1()') IS NULL
 OR to_regprocedure('public.has_active_login_sms_mfa_grant(uuid,uuid)') IS NULL
 OR to_regclass('public.custom_mfa_grants') IS NULL
 OR to_regclass('public.custom_mfa_factors') IS NULL
 OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='profiles' AND column_name='mfa_method')
 OR NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='profiles' AND column_name='mfa_enrollment_required')
 THEN RAISE EXCEPTION 'Expected canonical MFA schema missing'; END IF;
END $$;
insert into auth.users(id,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
select user_id,now(),now(),'{}','{}' from mfa_rotation_user;
-- Use the exact canonical account-lifecycle guard context for this synthetic
-- profile operation only; transaction-local, reset immediately, no trigger change.
select set_config('app.account_lifecycle_write','true',true) is not null;
insert into public.profiles(user_id,full_name,is_admin,account_status,is_active,profile_completion_status,registration_source,mfa_method,mfa_enrollment_required)
select user_id,'Temporary MFA rotation fixture',false,'ACTIVE',true,'COMPLETE','imported','sms',true from mfa_rotation_user
on conflict (user_id) do update set full_name=excluded.full_name,is_admin=excluded.is_admin,
 account_status=excluded.account_status,is_active=excluded.is_active,
 profile_completion_status=excluded.profile_completion_status,registration_source=excluded.registration_source,
 mfa_method=excluded.mfa_method,mfa_enrollment_required=excluded.mfa_enrollment_required;
select set_config('app.account_lifecycle_write','false',true) is not null;
-- Exact deployed evaluator requires this per-user active factor. The hash is
-- synthetic and no actual phone, SMS or global security setting is involved.
insert into public.custom_mfa_factors(user_id,factor_type,factor_status,phone_hash,metadata)
select user_id,'sms','active',encode(extensions.digest('mfa-rotation-fixture-phone','sha256'),'hex'),'{}'::jsonb from mfa_rotation_user;
insert into auth.sessions(id,user_id,created_at,updated_at,aal)
select session_id,user_id,now(),now(),'aal1' from mfa_rotation_sessions;
insert into public.session_security_state(session_id,user_id,auth_epoch,idle_expiry_at,absolute_expiry_at)
select s.session_id,s.user_id,p.auth_epoch,now()+interval '1 hour',now()+interval '2 hours'
from mfa_rotation_sessions s join public.profiles p on p.user_id=s.user_id;
insert into private.password_gateway_session_authorizations(session_id,user_id,login_method,identifier_hash,ip_hash,auth_session_created_at)
select session_id,user_id,'email',encode(extensions.digest('mfa-rotation-fixture','sha256'),'hex'),encode(extensions.digest('mfa-rotation-ip','sha256'),'hex'),now()
from mfa_rotation_sessions on conflict do nothing;
create temp table mfa_rotation_claims AS select n,jsonb_build_object('sub',user_id,'session_id',session_id,'role','authenticated','aal','aal1') claims
from mfa_rotation_sessions;
grant select on mfa_rotation_claims to authenticated;
select set_config('request.jwt.claims',claims::text,true) is not null from mfa_rotation_claims where n=1;
set local role authenticated;
DO $$
DECLARE r jsonb;
BEGIN
 r:=public.get_my_auth_access_state_v3();
 IF r->>'has_session' IS DISTINCT FROM 'true' OR r->>'access_level'='FULL'
    OR r->>'mfa_required' IS DISTINCT FROM 'true'
 THEN RAISE EXCEPTION 'Fixture precondition not met: required MFA session not restricted (level %, reason %)',r->>'access_level',r->>'reason_code'; END IF;
 ASSERT auth.jwt()=(SELECT claims FROM mfa_rotation_claims WHERE n=1),'Fixture claims mismatch';
 ASSERT NOT private.is_current_session_fully_authorized(),'Pre-MFA fixture unexpectedly authorized';
 ASSERT public.spark_realtime_authorize_v1()->>'access_level'='BLOCKED','Realtime accepted pre-MFA fixture';
END $$;
reset role;
-- Model exact database effect of successful OTP consume; no OTP, SMS or external communication.
insert into public.custom_mfa_grants(user_id,session_id,grant_type,factor_type,issued_at,expires_at,metadata)
select user_id,session_id,'login_mfa','sms',now(),now()+interval '5 minutes','{}'::jsonb
from mfa_rotation_sessions where n=1;
DO $$
BEGIN
 ASSERT public.has_active_login_sms_mfa_grant((SELECT user_id FROM mfa_rotation_user),(SELECT session_id FROM mfa_rotation_sessions WHERE n=1)),'Synthetic grant predicate not satisfied';
 ASSERT NOT public.has_active_login_sms_mfa_grant((SELECT user_id FROM mfa_rotation_user),(SELECT session_id FROM mfa_rotation_sessions WHERE n=2)),'Grant unexpectedly applies to other session';
 ASSERT (SELECT aal::text FROM auth.sessions WHERE id=(SELECT session_id FROM mfa_rotation_sessions WHERE n=1))='aal1','Native session unexpectedly changed';
END $$;
-- Do not update request.jwt.claims: exactly the same pre-MFA claim set is reused.
set local role authenticated;
DO $$
DECLARE r jsonb;
BEGIN
 ASSERT auth.jwt()=(SELECT claims FROM mfa_rotation_claims WHERE n=1),'Prior claim set changed';
 r:=public.get_my_auth_access_state_v3();
 IF r->>'access_level'='FULL' AND private.is_current_session_fully_authorized()
    AND public.spark_realtime_authorize_v1()->>'access_level'='FULL'
 THEN RAISE NOTICE 'ASVS_7_2_4_SMS_CANONICAL_PRE_MFA_REPLAY_CONFIRMED';
 ELSE RAISE EXCEPTION 'Prior claims did not achieve FULL after grant (level %, reason %)',r->>'access_level',r->>'reason_code'; END IF;
END $$;
reset role;
select set_config('request.jwt.claims',claims::text,true) is not null from mfa_rotation_claims where n=2;
set local role authenticated;
DO $$
BEGIN
 ASSERT public.get_my_auth_access_state_v3()->>'access_level' IS DISTINCT FROM 'FULL','Grant leaked to unrelated native session';
 ASSERT NOT private.is_current_session_fully_authorized(),'Peer session unexpectedly FULL';
END $$;
reset role;
rollback;
select 'ASVS_7_2_4_SMS_CANONICAL_REPRODUCTION_ROLLBACK_COMPLETE' as result;
