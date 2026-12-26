-- CANDIDATE SMS proof transaction regression; run only on disposable schema.
-- Synthetic generated UUIDs/hashes only. No SMS, real OTP or JWT; writes roll back.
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

-- Use actual challenge creation and consume behavior with synthetic hash values.
create temp table sms_exchange_values AS select n,user_id,session_id,
 encode(extensions.digest('synthetic-otp-'||n,'sha256'),'hex') otp_hash,
 encode(extensions.digest('synthetic-proof-'||n,'sha256'),'hex') proof_hash
from mfa_rotation_sessions;
alter table sms_exchange_values add column challenge_id uuid;
grant select on sms_exchange_values to authenticated,supabase_auth_admin,service_role;
DO $$
DECLARE v record; r jsonb;
BEGIN
 FOR v IN SELECT * FROM sms_exchange_values LOOP
  r:=public.create_sms_mfa_challenge_v3(v.user_id,v.session_id,v.otp_hash,encode(extensions.digest('mfa-rotation-fixture-phone','sha256'),'hex'),'login');
  ASSERT r->>'ok'='true','synthetic challenge creation failed';
  UPDATE sms_exchange_values SET challenge_id=(r->>'challenge_id')::uuid WHERE n=v.n;
 END LOOP;
END $$;
select set_config('request.jwt.claims',claims::text,true) is not null from mfa_rotation_claims where n=1;
set local role authenticated;
DO $$
BEGIN
 ASSERT public.get_my_auth_access_state_v3()->>'mfa_required'='true','synthetic account not MFA required';
 ASSERT public.get_my_auth_access_state_v3()->>'access_level' IS DISTINCT FROM 'FULL','pre-MFA old token FULL';
END $$;
reset role;
set local role service_role;
DO $$
DECLARE v record;r jsonb;
BEGIN
 SELECT * INTO v FROM sms_exchange_values WHERE n=2;
 r:=public.spark_consume_sms_mfa_exchange_v1(v.user_id,v.session_id,v.challenge_id,repeat('0',64),0,v.proof_hash);
 ASSERT r->>'ok'='false','wrong synthetic OTP accepted';
 SELECT * INTO v FROM sms_exchange_values WHERE n=1;
 r:=public.spark_consume_sms_mfa_exchange_v1(v.user_id,v.session_id,v.challenge_id,v.otp_hash,0,v.proof_hash);
 ASSERT r->>'ok'='true','synthetic OTP proof consume failed';
END $$;
reset role;
DO $$
BEGIN
 ASSERT (SELECT count(*) FROM private.spark_sms_mfa_exchange_proofs WHERE proof_hash=(SELECT proof_hash FROM sms_exchange_values WHERE n=1) AND consumed_at IS NULL)=1,'proof missing';
 ASSERT NOT EXISTS(SELECT 1 FROM private.spark_sms_mfa_exchange_proofs WHERE proof_hash=(SELECT proof_hash FROM sms_exchange_values WHERE n=2)),'wrong OTP produced proof';
 ASSERT NOT EXISTS(SELECT 1 FROM public.custom_mfa_grants WHERE user_id=(SELECT user_id FROM mfa_rotation_user) AND session_id=(SELECT session_id FROM mfa_rotation_sessions WHERE n=1) AND revoked_at IS NULL),'old login grant left active';
END $$;
set local role authenticated;
DO $$ BEGIN
 ASSERT auth.jwt()=(SELECT claims FROM mfa_rotation_claims WHERE n=1),'old claims changed';
 ASSERT public.get_my_auth_access_state_v3()->>'access_level' IS DISTINCT FROM 'FULL','OTP proof alone gave FULL';
 ASSERT public.spark_realtime_authorize_v1()->>'access_level'='BLOCKED','OTP proof alone opened Realtime';
END $$;
reset role;
-- Native function authenticates the binding; peer cannot redeem the proof.
set local role supabase_auth_admin;
DO $$
DECLARE a record;b record;denied boolean:=false;
BEGIN
 SELECT * INTO a FROM sms_exchange_values WHERE n=1; SELECT * INTO b FROM sms_exchange_values WHERE n=2;
 BEGIN PERFORM public.spark_activate_sms_mfa_exchange_native_v1(b.user_id,b.session_id,0,1,a.proof_hash);
 EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
 ASSERT denied,'proof redeemed by wrong session';
 PERFORM public.spark_activate_sms_mfa_exchange_native_v1(a.user_id,a.session_id,0,1,a.proof_hash);
END $$;
-- Simulate exact next-generation write of native issuer in the SAME uncommitted
-- transaction; actual native access/refresh issuance is covered by endpoint probe.
UPDATE auth.sessions SET spark_auth_generation=1 WHERE id=(SELECT session_id FROM mfa_rotation_sessions WHERE n=1);
reset role;
set local role authenticated;
DO $$ BEGIN
 ASSERT auth.jwt()=(SELECT claims FROM mfa_rotation_claims WHERE n=1),'old claims changed';
 ASSERT NOT public.spark_session_is_live_v1(),'old generation live after exchange';
 ASSERT public.get_my_auth_access_state_v3()->>'access_level' IS DISTINCT FROM 'FULL','old generation obtained FULL';
 ASSERT public.spark_realtime_authorize_v1()->>'access_level'='BLOCKED','old generation Realtime accepted';
END $$;
reset role;
select set_config('request.jwt.claims',(claims||jsonb_build_object('spark_auth_generation',1))::text,true) is not null from mfa_rotation_claims where n=1;
set local role authenticated;
DO $$
DECLARE r jsonb;
BEGIN
 ASSERT public.spark_session_is_live_v1(),'new generation invalid';
 ASSERT private.is_current_session_fully_authorized(),'generation-bound SMS grant not FULL';
 r:=public.spark_realtime_authorize_v1();
 ASSERT r->>'access_level'='FULL' AND r->>'session_id'=(SELECT session_id::text FROM mfa_rotation_sessions WHERE n=1),'new Realtime generation not FULL';
END $$;
reset role;
set local role supabase_auth_admin;
DO $$
DECLARE v record;denied boolean:=false;
BEGIN
 SELECT * INTO v FROM sms_exchange_values WHERE n=1;
 BEGIN PERFORM public.spark_activate_sms_mfa_exchange_native_v1(v.user_id,v.session_id,1,2,v.proof_hash);
 EXCEPTION WHEN insufficient_privilege THEN denied:=true; END;
 ASSERT denied,'consumed proof replay accepted';
END $$;
reset role;
select set_config('request.jwt.claims',claims::text,true) is not null from mfa_rotation_claims where n=2;
set local role authenticated;
DO $$ BEGIN
 ASSERT public.get_my_auth_access_state_v3()->>'access_level' IS DISTINCT FROM 'FULL','proof leaked to peer session';
END $$;
reset role;
rollback;
select 'SMS_MFA_GENERATION_CANONICAL_SQL_PASS_ROLLBACK' as result;
