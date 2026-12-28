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
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,created_at timestamptz NOT NULL);
CREATE TABLE auth.mfa_amr_claims(session_id uuid,authentication_method text,updated_at timestamptz);
CREATE FUNCTION private.is_current_session_fully_authorized() RETURNS boolean LANGUAGE sql STABLE AS $$SELECT COALESCE(auth.jwt()->>'full'='true',false)$$;
CREATE FUNCTION public.spark_session_is_live_v1() RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM auth.sessions s WHERE s.user_id=auth.uid() AND s.id=(auth.jwt()->>'session_id')::uuid)
$$;
CREATE FUNCTION public.revoke_session_security_state(p_sid uuid,p_actor uuid,p_reason text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN DELETE FROM auth.sessions WHERE id=p_sid AND user_id=p_actor; RETURN jsonb_build_object('ok',FOUND); END $$;
CREATE FUNCTION public.revoke_other_sessions(p_actor uuid,p_keep uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN DELETE FROM auth.sessions WHERE user_id=p_actor AND id<>p_keep; RETURN jsonb_build_object('ok',true); END $$;
CREATE FUNCTION public.revoke_all_sessions(p_actor uuid) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN DELETE FROM auth.sessions WHERE user_id=p_actor; RETURN jsonb_build_object('ok',true); END $$;
REVOKE ALL ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.revoke_all_sessions(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.revoke_all_sessions(uuid) TO service_role;
\ir ../../supabase/migrations/20261228054300_asvs_l2_session_revoke_reauth.sql

CREATE FUNCTION pg_temp.claims(p_user uuid,p_session uuid,p_full boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $$
BEGIN PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',p_user,'session_id',p_session,'full',p_full)::text,true); END $$;
DO $$
DECLARE
 actor uuid:='00000000-0000-0000-0000-000000000001';
 other uuid:='00000000-0000-0000-0000-000000000002';
 source uuid:='10000000-0000-0000-0000-000000000001';
 target uuid:='10000000-0000-0000-0000-000000000002';
 old2 uuid:='10000000-0000-0000-0000-000000000003';
 foreignsid uuid:='10000000-0000-0000-0000-000000000004';
 fresh uuid:='10000000-0000-0000-0000-000000000005';
 fresh2 uuid:='10000000-0000-0000-0000-000000000006';
 fresh3 uuid:='10000000-0000-0000-0000-000000000007';
 h1 text:=repeat('1',64); h2 text:=repeat('2',64); h3 text:=repeat('3',64); h4 text:=repeat('4',64); h5 text:=repeat('5',64);
BEGIN
 ASSERT NOT has_function_privilege('anon','public.spark_begin_session_revoke_v1(text,uuid,text)','EXECUTE');
 ASSERT NOT has_function_privilege('service_role','public.spark_complete_session_revoke_v1(text)','EXECUTE');
 ASSERT has_function_privilege('authenticated','public.spark_complete_session_revoke_v1(text)','EXECUTE');
 ASSERT NOT has_table_privilege('authenticated','private.spark_session_revoke_intents','SELECT');
 INSERT INTO auth.sessions VALUES(source,actor,clock_timestamp()-interval '1 hour'),(target,actor,clock_timestamp()-interval '1 hour'),
 (old2,actor,clock_timestamp()-interval '1 hour'),(foreignsid,other,clock_timestamp()-interval '1 hour');
 INSERT INTO auth.mfa_amr_claims VALUES(source,'password',clock_timestamp()-interval '1 hour'),(old2,'password',clock_timestamp()-interval '1 hour');
 PERFORM pg_temp.claims(actor,source);
 ASSERT (public.spark_begin_session_revoke_v1('one',foreignsid,h1)->>'ok')='false','foreign target accepted';
 ASSERT (public.spark_begin_session_revoke_v1('one',source,h1)->>'ok')='false','local scope should remain separate';
 ASSERT (public.spark_begin_session_revoke_v1('all',target,h1)->>'ok')='false','unexpected target';
 ASSERT (public.spark_begin_session_revoke_v1('one',target,h1)->>'ok')='true';
 ASSERT (public.spark_pending_session_revoke_v1(h1)->>'ready')='false';
 ASSERT (public.spark_complete_session_revoke_v1(h1)->>'ok')='false','current session accepted';
 PERFORM pg_temp.claims(actor,old2);
 ASSERT (public.spark_complete_session_revoke_v1(h1)->>'ok')='false','old second session accepted';
 PERFORM pg_temp.claims(other,foreignsid);
 ASSERT (public.spark_pending_session_revoke_v1(h1)->>'ok')='false','foreign intent disclosed';
 ASSERT (public.spark_complete_session_revoke_v1(h1)->>'ok')='false','foreign account authorized';
 INSERT INTO auth.sessions VALUES(fresh,actor,clock_timestamp());
 PERFORM pg_temp.claims(actor,fresh);
 ASSERT (public.spark_complete_session_revoke_v1(h1)->>'ok')='false','no authentication method';
 INSERT INTO auth.mfa_amr_claims VALUES(fresh,'token_refresh',clock_timestamp());
 ASSERT (public.spark_complete_session_revoke_v1(h1)->>'ok')='false','refresh accepted as reauthentication';
 INSERT INTO auth.mfa_amr_claims VALUES(fresh,'password',clock_timestamp());
 PERFORM pg_temp.claims(actor,fresh,false);
 ASSERT (public.spark_complete_session_revoke_v1(h1)->>'ok')='false','restricted new session accepted';
 PERFORM pg_temp.claims(actor,fresh);
 ASSERT (public.spark_pending_session_revoke_v1(h1)->>'ready')='true','fresh password login not ready';
 ASSERT (public.spark_complete_session_revoke_v1(h1)->>'ok')='true','fresh password login failed';
 ASSERT NOT EXISTS(SELECT 1 FROM auth.sessions WHERE id=target);
 ASSERT EXISTS(SELECT 1 FROM auth.sessions WHERE id=old2);
 ASSERT (public.spark_complete_session_revoke_v1(h1)->>'ok')='false','replay accepted';

 ASSERT (public.spark_begin_session_revoke_v1('others',NULL,h2)->>'ok')='true';
 INSERT INTO auth.sessions VALUES(fresh2,actor,clock_timestamp());
 INSERT INTO auth.mfa_amr_claims VALUES(fresh2,'otp',clock_timestamp());
 PERFORM pg_temp.claims(actor,fresh2);
 ASSERT (public.spark_complete_session_revoke_v1(h2)->>'ok')='true','fresh SMS OTP login failed';
 ASSERT (SELECT count(*) FROM auth.sessions WHERE user_id=actor)=1;
 ASSERT EXISTS(SELECT 1 FROM auth.sessions WHERE id=fresh2);
 ASSERT EXISTS(SELECT 1 FROM auth.sessions WHERE id=foreignsid);

 ASSERT (public.spark_begin_session_revoke_v1('all',NULL,h3)->>'ok')='true';
 ASSERT (public.spark_begin_session_revoke_v1('all',NULL,h4)->>'ok')='true';
 ASSERT (public.spark_begin_session_revoke_v1('all',NULL,h5)->>'ok')='true';
 PERFORM public.spark_cancel_session_revoke_v1(h4);
 UPDATE private.spark_session_revoke_intents SET expires_at=clock_timestamp()-interval '1 minute' WHERE proof_hash=h5;
 INSERT INTO auth.sessions VALUES(fresh3,actor,clock_timestamp());
 INSERT INTO auth.mfa_amr_claims VALUES(fresh3,'oauth',clock_timestamp());
 PERFORM pg_temp.claims(actor,fresh3);
 ASSERT (public.spark_complete_session_revoke_v1(h4)->>'ok')='false','canceled operation accepted';
 ASSERT (public.spark_complete_session_revoke_v1(h5)->>'ok')='false','expired operation accepted';
 ASSERT (public.spark_complete_session_revoke_v1(h3)->>'ok')='true','fresh OIDC FULL session failed';
 ASSERT NOT EXISTS(SELECT 1 FROM auth.sessions WHERE user_id=actor);
 ASSERT EXISTS(SELECT 1 FROM auth.sessions WHERE id=foreignsid);
END $$;
ROLLBACK;
