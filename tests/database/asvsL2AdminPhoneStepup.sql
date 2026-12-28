\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT current_setting('request.jwt.claims',true)::jsonb$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT (auth.jwt()->>'sub')::uuid$$;
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,spark_auth_generation bigint NOT NULL);
CREATE TABLE auth.mfa_amr_claims(session_id uuid,authentication_method text,updated_at timestamptz);
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,is_admin boolean,is_security_admin boolean,is_active boolean,account_status text);
CREATE FUNCTION private.is_current_session_fully_authorized() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT COALESCE(auth.jwt()->>'full'='true',false)$$;
CREATE FUNCTION public.spark_session_is_live_v1() RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.user_id=auth.uid() AND s.id=(auth.jwt()->>'session_id')::uuid
 AND s.spark_auth_generation::text=COALESCE(auth.jwt()->>'spark_auth_generation','0'))
$$;
\ir ../../supabase/migrations/20261228053500_asvs_l2_admin_phone_stepup.sql

INSERT INTO public.profiles VALUES
 ('00000000-0000-0000-0000-000000000001',true,true,true,'ACTIVE'),
 ('00000000-0000-0000-0000-000000000002',false,false,true,'ACTIVE'),
 ('00000000-0000-0000-0000-000000000003',true,false,true,'ACTIVE'),
 ('00000000-0000-0000-0000-000000000004',false,false,true,'ACTIVE'),
 ('00000000-0000-0000-0000-000000000005',false,false,false,'SUSPENDED');
INSERT INTO auth.sessions VALUES
 ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000001',0),
 ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000001',1),
 ('10000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000003',0);
CREATE FUNCTION pg_temp.claims(p_user uuid,p_session uuid,p_generation bigint,p_aal text,p_full boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_user,'session_id',p_session,'spark_auth_generation',p_generation,'aal',p_aal,'full',p_full)::text,true); END $$;

DO $$
DECLARE
 actor uuid:='00000000-0000-0000-0000-000000000001';
 target uuid:='00000000-0000-0000-0000-000000000002';
 ordinary_admin uuid:='00000000-0000-0000-0000-000000000003';
 other uuid:='00000000-0000-0000-0000-000000000004';
 suspended uuid:='00000000-0000-0000-0000-000000000005';
 sid uuid:='10000000-0000-0000-0000-000000000001';
 sid2 uuid:='10000000-0000-0000-0000-000000000002';
 sid3 uuid:='10000000-0000-0000-0000-000000000003';
 phone text:='989000000001'; second_phone text:='989000000002';
 result jsonb; proof1 uuid; proof2 uuid; proof3 uuid; proof4 uuid; proof5 uuid;
BEGIN
 ASSERT NOT has_function_privilege('anon','public.spark_begin_admin_phone_change_v1(uuid,text)','EXECUTE');
 ASSERT NOT has_function_privilege('service_role','public.spark_consume_admin_phone_change_v1(uuid,text,uuid)','EXECUTE');
 ASSERT has_function_privilege('authenticated','public.spark_begin_admin_phone_change_v1(uuid,text)','EXECUTE');
 ASSERT NOT has_table_privilege('authenticated','private.spark_admin_phone_change_proofs','SELECT');
 ASSERT NOT has_table_privilege('authenticated','private.spark_admin_phone_change_proofs','UPDATE');
 PERFORM pg_temp.claims(ordinary_admin,sid3,0,'aal2');
 ASSERT (public.spark_begin_admin_phone_change_v1(target,phone)->>'ok')='false','ordinary admin accepted';
 PERFORM pg_temp.claims(actor,sid,0,'aal2');
 ASSERT (public.spark_begin_admin_phone_change_v1(actor,phone)->>'ok')='false','self accepted';
 ASSERT (public.spark_begin_admin_phone_change_v1(ordinary_admin,phone)->>'ok')='false','privileged target accepted';
 ASSERT (public.spark_begin_admin_phone_change_v1(suspended,phone)->>'ok')='false','inactive target accepted';
 ASSERT (public.spark_begin_admin_phone_change_v1(target,'bad')->>'ok')='false','bad phone accepted';
 result:=public.spark_begin_admin_phone_change_v1(target,phone);
 ASSERT (result->>'ok')='true','eligible challenge denied';
 proof1:=(result->>'proof_id')::uuid;
 proof2:=(public.spark_begin_admin_phone_change_v1(target,phone)->>'proof_id')::uuid;
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof1)->>'ok')='false','existing FULL/AAL2 accepted without fresh TOTP';

 UPDATE auth.sessions SET spark_auth_generation=1 WHERE id=sid;
 INSERT INTO auth.mfa_amr_claims VALUES(sid,'totp',clock_timestamp());
 PERFORM pg_temp.claims(actor,sid,1,'aal2');
 ASSERT (public.spark_consume_admin_phone_change_v1(other,phone,proof1)->>'ok')='false','target substitution';
 ASSERT (public.spark_consume_admin_phone_change_v1(target,second_phone,proof1)->>'ok')='false','phone substitution';
 PERFORM pg_temp.claims(actor,sid2,1,'aal2');
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof1)->>'ok')='false','session substitution';
 PERFORM pg_temp.claims(actor,sid,1,'aal1');
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof1)->>'ok')='false','AAL1 accepted';
 PERFORM pg_temp.claims(actor,sid,1,'aal2');
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof1)->>'ok')='true','valid fresh TOTP denied';
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof1)->>'ok')='false','proof replay';
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof2)->>'ok')='false','one TOTP accepted for two challenges';

 proof3:=(public.spark_begin_admin_phone_change_v1(target,phone)->>'proof_id')::uuid;
 UPDATE auth.sessions SET spark_auth_generation=2 WHERE id=sid;
 PERFORM pg_temp.claims(actor,sid,2,'aal2');
 -- Old TOTP from the first challenge is not fresh enough for the new proof.
 UPDATE auth.mfa_amr_claims SET updated_at=(SELECT created_at-interval '1 second' FROM private.spark_admin_phone_change_proofs WHERE id=proof3) WHERE session_id=sid;
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof3)->>'ok')='false','native generation without fresh TOTP accepted';
 UPDATE auth.mfa_amr_claims SET updated_at=clock_timestamp() WHERE session_id=sid;
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof3)->>'ok')='true','new verified TOTP denied';

 proof4:=(public.spark_begin_admin_phone_change_v1(target,phone)->>'proof_id')::uuid;
 UPDATE private.spark_admin_phone_change_proofs SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=proof4;
 proof5:=(public.spark_begin_admin_phone_change_v1(target,phone)->>'proof_id')::uuid;
 UPDATE auth.sessions SET spark_auth_generation=3 WHERE id=sid;
 UPDATE auth.mfa_amr_claims SET updated_at=clock_timestamp() WHERE session_id=sid;
 PERFORM pg_temp.claims(actor,sid,3,'aal2');
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof4)->>'ok')='false','expired proof accepted';
 UPDATE public.profiles SET is_admin=true WHERE user_id=target;
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof5)->>'ok')='false','target promoted after challenge';
 UPDATE public.profiles SET is_admin=false WHERE user_id=target;
 PERFORM pg_temp.claims(actor,sid,3,'aal2',false);
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof5)->>'ok')='false','restricted session accepted';
 PERFORM pg_temp.claims(actor,sid,3,'aal2');
 UPDATE public.profiles SET is_security_admin=false WHERE user_id=actor;
 ASSERT (public.spark_consume_admin_phone_change_v1(target,phone,proof5)->>'ok')='false','actor demoted after challenge';
END $$;
ROLLBACK;
