-- ASVS 7.5.2: dedicated remote session-revocation intent.
-- Reauthentication uses the existing first-party Auth origin and the account's
-- existing password, SMS or bank SSO + mandatory local MFA. No new factor required.
DO $$ BEGIN
 IF to_regprocedure('private.is_current_session_fully_authorized()') IS NULL
 OR to_regprocedure('public.spark_session_is_live_v1()') IS NULL
 OR to_regprocedure('public.revoke_session_security_state(uuid,uuid,text)') IS NULL
 OR to_regprocedure('public.revoke_other_sessions(uuid,uuid)') IS NULL
 OR to_regprocedure('public.revoke_all_sessions(uuid)') IS NULL
 OR to_regclass('auth.mfa_amr_claims') IS NULL
 THEN RAISE EXCEPTION 'Session/auth prerequisites missing'; END IF;
 IF has_function_privilege('authenticated','public.revoke_session_security_state(uuid,uuid,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.revoke_other_sessions(uuid,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.revoke_all_sessions(uuid)','EXECUTE')
 OR has_function_privilege('anon','public.revoke_session_security_state(uuid,uuid,text)','EXECUTE')
 OR has_function_privilege('anon','public.revoke_other_sessions(uuid,uuid)','EXECUTE')
 OR has_function_privilege('anon','public.revoke_all_sessions(uuid)','EXECUTE')
 THEN RAISE EXCEPTION 'Legacy revocation RPC directly exposed'; END IF;
END $$;
CREATE TABLE IF NOT EXISTS private.spark_session_revoke_intents (
 proof_hash text PRIMARY KEY CHECK(proof_hash ~ '^[0-9a-f]{64}$'),
 actor_id uuid NOT NULL,
 source_session_id uuid NOT NULL,
 operation text NOT NULL CHECK(operation IN ('one','others','all')),
 target_session_id uuid,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 CHECK((operation='one')=(target_session_id IS NOT NULL))
);
REVOKE ALL ON TABLE private.spark_session_revoke_intents FROM PUBLIC, anon, authenticated, service_role;
CREATE INDEX IF NOT EXISTS spark_session_revoke_expiry ON private.spark_session_revoke_intents(actor_id,expires_at);

CREATE OR REPLACE FUNCTION public.spark_begin_session_revoke_v1(p_operation text,p_target uuid,p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid:=auth.uid(); sid uuid; now_at timestamptz:=clock_timestamp();
BEGIN
 IF actor IS NULL OR NOT COALESCE(private.is_current_session_fully_authorized(),false)
 OR NOT COALESCE(public.spark_session_is_live_v1(),false)
 THEN RETURN jsonb_build_object('ok',false,'error','SESSION_ACCESS'); END IF;
 IF p_operation NOT IN ('one','others','all') OR p_operation IS NULL OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
 THEN RETURN jsonb_build_object('ok',false,'error','INVALID_REQUEST'); END IF;
 BEGIN sid:=(auth.jwt()->>'session_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('ok',false,'error','SESSION_ACCESS'); END;
 -- Normal local sign-out remains independent and does not require this proof.
 PERFORM 1 FROM auth.sessions s WHERE s.id=sid AND s.user_id=actor FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','SESSION_ACCESS'); END IF;
 IF (p_operation='one' AND (p_target IS NULL OR p_target=sid OR NOT EXISTS(
  SELECT 1 FROM auth.sessions s WHERE s.id=p_target AND s.user_id=actor)))
 OR (p_operation<>'one' AND p_target IS NOT NULL)
 THEN RETURN jsonb_build_object('ok',false,'error','SESSION_ACCESS'); END IF;
 DELETE FROM private.spark_session_revoke_intents WHERE actor_id=actor AND expires_at<=now_at;
 IF (SELECT count(*) FROM private.spark_session_revoke_intents p WHERE p.source_session_id=sid AND p.expires_at>now_at)>=8 THEN
  RETURN jsonb_build_object('ok',false,'error','RATE_LIMITED'); END IF;
 INSERT INTO private.spark_session_revoke_intents(proof_hash,actor_id,source_session_id,operation,target_session_id,created_at,expires_at)
 VALUES(p_hash,actor,sid,p_operation,p_target,now_at,now_at+interval '10 minutes')
 ON CONFLICT DO NOTHING;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','INVALID_REQUEST'); END IF;
 RETURN jsonb_build_object('ok',true);
END $$;

-- Actual new session creation and native authentication method are checked at
-- confirmation. Ordinary refresh, a preexisting session, and a different
-- account do not count as reauthentication.
CREATE OR REPLACE FUNCTION private.spark_session_revoke_fresh_v1(p_actor uuid,p_sid uuid,p_source uuid,p_after timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
 SELECT p_sid IS DISTINCT FROM p_source
 AND EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=p_sid AND s.user_id=p_actor AND s.created_at>=p_after)
 AND EXISTS(SELECT 1 FROM auth.mfa_amr_claims m WHERE m.session_id=p_sid
  AND m.authentication_method IN ('password','otp','phone','oauth','totp') AND m.updated_at>=p_after);
$$;
REVOKE ALL ON FUNCTION private.spark_session_revoke_fresh_v1(uuid,uuid,uuid,timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.spark_pending_session_revoke_v1(p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid:=auth.uid(); sid uuid; intent private.spark_session_revoke_intents%ROWTYPE;
BEGIN
 IF actor IS NULL OR NOT COALESCE(private.is_current_session_fully_authorized(),false)
 OR NOT COALESCE(public.spark_session_is_live_v1(),false)
 THEN RETURN jsonb_build_object('ok',false); END IF;
 BEGIN sid:=(auth.jwt()->>'session_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN RETURN jsonb_build_object('ok',false); END;
 SELECT * INTO intent FROM private.spark_session_revoke_intents p WHERE p.proof_hash=p_hash AND p.actor_id=actor
 AND p.consumed_at IS NULL AND p.expires_at>clock_timestamp();
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false); END IF;
 RETURN jsonb_build_object('ok',true,'operation',intent.operation,'target_session_id',intent.target_session_id,
 'ready',COALESCE(private.spark_session_revoke_fresh_v1(actor,sid,intent.source_session_id,intent.created_at),false));
END $$;

CREATE OR REPLACE FUNCTION public.spark_complete_session_revoke_v1(p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid:=auth.uid(); sid uuid; intent private.spark_session_revoke_intents%ROWTYPE; result jsonb;
BEGIN
 IF actor IS NULL OR NOT COALESCE(private.is_current_session_fully_authorized(),false)
 OR NOT COALESCE(public.spark_session_is_live_v1(),false)
 THEN RETURN jsonb_build_object('ok',false,'error','SESSION_ACCESS'); END IF;
 BEGIN sid:=(auth.jwt()->>'session_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('ok',false,'error','SESSION_ACCESS'); END;
 PERFORM 1 FROM auth.sessions s WHERE s.id=sid AND s.user_id=actor FOR UPDATE;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','SESSION_ACCESS'); END IF;
 SELECT * INTO intent FROM private.spark_session_revoke_intents p WHERE p.proof_hash=p_hash AND p.actor_id=actor
 AND p.consumed_at IS NULL AND p.expires_at>clock_timestamp() FOR UPDATE;
 IF NOT FOUND OR NOT COALESCE(private.spark_session_revoke_fresh_v1(actor,sid,intent.source_session_id,intent.created_at),false)
 THEN RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 -- Claim and native revocation happen in this same database transaction.
 UPDATE private.spark_session_revoke_intents SET consumed_at=clock_timestamp() WHERE proof_hash=p_hash;
 CASE intent.operation
 WHEN 'one' THEN
  IF intent.target_session_id=sid THEN RETURN jsonb_build_object('ok',false,'error','SESSION_ACCESS'); END IF;
  result:=public.revoke_session_security_state(intent.target_session_id,actor,'user_revoke');
 WHEN 'others' THEN result:=public.revoke_other_sessions(actor,sid);
 WHEN 'all' THEN result:=public.revoke_all_sessions(actor);
 ELSE RETURN jsonb_build_object('ok',false,'error','INVALID_REQUEST');
 END CASE;
 IF result->>'ok' IS DISTINCT FROM 'true' THEN RETURN jsonb_build_object('ok',false,'error','REVOKE_FAILED'); END IF;
 RETURN jsonb_build_object('ok',true,'operation',intent.operation);
END $$;
CREATE OR REPLACE FUNCTION public.spark_cancel_session_revoke_v1(p_hash text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=''
AS $$
 DELETE FROM private.spark_session_revoke_intents WHERE actor_id=auth.uid() AND proof_hash=p_hash
 AND consumed_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.spark_begin_session_revoke_v1(text,uuid,text),public.spark_pending_session_revoke_v1(text),
 public.spark_complete_session_revoke_v1(text),public.spark_cancel_session_revoke_v1(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.spark_begin_session_revoke_v1(text,uuid,text),public.spark_pending_session_revoke_v1(text),
 public.spark_complete_session_revoke_v1(text),public.spark_cancel_session_revoke_v1(text) TO authenticated;
NOTIFY pgrst,'reload schema';
