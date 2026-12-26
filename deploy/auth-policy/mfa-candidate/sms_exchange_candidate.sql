-- CANDIDATE TEST ONLY. Coordinate native issuer + staged generation guard +
-- Edge and client; never deploy partial. Apply through an outer transaction.
-- Exact reviewed production definitions are asserted before changing the predicate
-- or wrapping the original OTP consume. No historical business guard is removed.
DO $pre$
DECLARE v_consume oid:=to_regprocedure('public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text)');
        v_grant oid:=to_regprocedure('private.has_active_login_sms_mfa_grant_impl(uuid,uuid)');
BEGIN
 IF v_consume IS NULL OR v_grant IS NULL
 OR (SELECT md5(regexp_replace(lower(prosrc),'[[:space:]]+','','g')) FROM pg_proc WHERE oid=v_consume) IS DISTINCT FROM 'd936831c898d105a6adc749f561d278f'
 OR (SELECT md5(regexp_replace(lower(prosrc),'[[:space:]]+','','g')) FROM pg_proc WHERE oid=v_grant) IS DISTINCT FROM 'f6503ef74beaf530422e08587e137ebe'
 THEN RAISE EXCEPTION 'Reviewed SMS MFA definitions changed; inspect before candidate'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='auth.sessions'::regclass AND attname='spark_auth_generation' AND atttypid='bigint'::regtype AND attnotnull AND NOT attisdropped)
 OR position('spark_auth_generation' in pg_get_functiondef('public.spark_session_is_live_v1()'::regprocedure))=0
 THEN RAISE EXCEPTION 'Native and backend generation candidates required first'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='supabase_auth_admin')
 OR NOT has_schema_privilege('supabase_auth_admin','public','USAGE')
 OR pg_has_role('authenticator','supabase_auth_admin','MEMBER')
 OR pg_has_role('service_role','supabase_auth_admin','MEMBER')
 OR pg_has_role('authenticated','supabase_auth_admin','MEMBER')
 OR pg_has_role('anon','supabase_auth_admin','MEMBER')
 THEN RAISE EXCEPTION 'Native DB role isolation not established'; END IF;
END $pre$;

-- NULL means pre-candidate/unexchanged grant, never a valid login SMS grant.
-- Existing SMS sessions therefore require new MFA at coordinated deployment.
ALTER TABLE public.custom_mfa_grants ADD COLUMN spark_auth_generation bigint
 CHECK (spark_auth_generation IS NULL OR spark_auth_generation>=0);

CREATE TABLE private.spark_sms_mfa_exchange_proofs(
 proof_hash text PRIMARY KEY CHECK(proof_hash ~ '^[0-9a-f]{64}$'),
 challenge_id uuid NOT NULL UNIQUE REFERENCES public.custom_mfa_challenges(id) ON DELETE CASCADE,
 source_grant_id uuid NOT NULL UNIQUE REFERENCES public.custom_mfa_grants(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL REFERENCES auth.sessions(id) ON DELETE CASCADE,
 generation bigint NOT NULL CHECK(generation>=0),
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.spark_sms_mfa_exchange_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.spark_sms_mfa_exchange_proofs FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;

CREATE OR REPLACE FUNCTION private.has_active_login_sms_mfa_grant_impl(p_user_id uuid,p_session_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
 SELECT auth.uid()=p_user_id AND public.spark_session_is_live_v1() AND EXISTS (
    SELECT 1 FROM public.custom_mfa_grants g
    JOIN public.custom_mfa_factors f ON f.user_id=g.user_id AND f.factor_type='sms' AND f.factor_status='active'
    JOIN auth.sessions a ON a.id=g.session_id AND a.user_id=g.user_id
    WHERE g.user_id=p_user_id AND g.session_id=p_session_id AND g.grant_type='login_mfa'
      AND g.factor_type='sms' AND g.revoked_at IS NULL AND g.consumed_at IS NULL AND g.expires_at>now()
      AND (a.not_after IS NULL OR a.not_after>now())
      AND g.spark_auth_generation=a.spark_auth_generation
 );
$$;

-- Consume through the original exact routine, preserving both login and
-- enrollment/switch paths, attempt limits, audit and session expiry.
-- The old routine's temporary old-generation grant is invalid (NULL generation)
-- and immediately revoked within this same transaction. No committed FULL window.
CREATE FUNCTION public.spark_consume_sms_mfa_exchange_v1(
 p_user_id uuid,p_session_id uuid,p_challenge_id uuid,p_otp_hash text,
 p_generation bigint,p_exchange_hash text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_result jsonb; v_source public.custom_mfa_grants%ROWTYPE; v_expiry timestamptz;
BEGIN
 IF p_user_id IS NULL OR p_session_id IS NULL OR p_challenge_id IS NULL OR p_generation IS NULL OR p_generation<0
 OR p_otp_hash IS NULL OR p_otp_hash !~ '^[0-9a-f]{64}$'
 OR p_exchange_hash IS NULL OR p_exchange_hash !~ '^[0-9a-f]{64}$'
 THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 -- Lock native session first, matching native redemption ordering.
 PERFORM 1 FROM auth.sessions a JOIN auth.users u ON u.id=a.user_id
 WHERE a.id=p_session_id AND a.user_id=p_user_id AND a.spark_auth_generation=p_generation
 AND (a.not_after IS NULL OR a.not_after>now())
 AND (u.banned_until IS NULL OR u.banned_until<=now()) FOR UPDATE OF a;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','SESSION_INVALID'); END IF;

 v_result:=public.consume_sms_mfa_challenge_v3(p_user_id,p_session_id,p_challenge_id,p_otp_hash);
 IF v_result->>'ok' IS DISTINCT FROM 'true' THEN RETURN v_result; END IF;
 SELECT * INTO STRICT v_source FROM public.custom_mfa_grants g
 WHERE g.user_id=p_user_id AND g.session_id=p_session_id AND g.grant_type='login_mfa'
 AND g.factor_type='sms' AND g.revoked_at IS NULL AND g.consumed_at IS NULL
 AND g.spark_auth_generation IS NULL AND g.metadata->>'challenge_id'=p_challenge_id::text FOR UPDATE;
 IF v_source.expires_at<=now() THEN RAISE EXCEPTION 'Invalid SMS exchange grant expiry'; END IF;
 UPDATE public.custom_mfa_grants SET revoked_at=now()
 WHERE id=v_source.id AND user_id=p_user_id AND session_id=p_session_id AND revoked_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'SMS exchange grant state changed'; END IF;
 v_expiry:=LEAST(v_source.expires_at,now()+interval '120 seconds');
 -- Retire earlier outstanding proofs for the same native authentication context.
 DELETE FROM private.spark_sms_mfa_exchange_proofs
 WHERE user_id=p_user_id AND session_id=p_session_id AND (consumed_at IS NULL OR expires_at<=now());
 INSERT INTO private.spark_sms_mfa_exchange_proofs(proof_hash,challenge_id,source_grant_id,user_id,session_id,generation,expires_at)
 VALUES(p_exchange_hash,p_challenge_id,v_source.id,p_user_id,p_session_id,p_generation,v_expiry);
 RETURN jsonb_build_object('ok',true,'expires_at',v_expiry);
END;
$$;
REVOKE ALL ON FUNCTION public.spark_consume_sms_mfa_exchange_v1(uuid,uuid,uuid,text,bigint,text) FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.spark_consume_sms_mfa_exchange_v1(uuid,uuid,uuid,text,bigint,text) TO service_role;
-- Do not allow old Edge code/direct service RPC to publish old grants after cutover.
-- Owner remains able to call unchanged function inside the staged wrapper.
REVOKE ALL ON FUNCTION public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;

-- Native issuer only: called within the locked Auth transaction before it
-- increments the native generation and emits a new access/refresh pair.
CREATE FUNCTION public.spark_activate_sms_mfa_exchange_native_v1(
 p_user_id uuid,p_session_id uuid,p_old_generation bigint,p_next_generation bigint,p_exchange_hash text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_proof private.spark_sms_mfa_exchange_proofs%ROWTYPE;
        v_source public.custom_mfa_grants%ROWTYPE;
BEGIN
 IF p_user_id IS NULL OR p_session_id IS NULL OR p_old_generation IS NULL OR p_old_generation<0
 OR p_old_generation=9223372036854775807 OR p_next_generation IS DISTINCT FROM p_old_generation+1
 OR p_exchange_hash IS NULL OR p_exchange_hash !~ '^[0-9a-f]{64}$'
 THEN RAISE EXCEPTION 'MFA_EXCHANGE_DENIED' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM auth.sessions a JOIN auth.users u ON u.id=a.user_id
 JOIN public.session_security_state s ON s.session_id=a.id AND s.user_id=a.user_id
 JOIN public.profiles p ON p.user_id=a.user_id
 WHERE a.id=p_session_id AND a.user_id=p_user_id AND a.spark_auth_generation=p_old_generation
 AND (a.not_after IS NULL OR a.not_after>now()) AND (u.banned_until IS NULL OR u.banned_until<=now())
 AND s.revoked_at IS NULL AND s.idle_expiry_at>now() AND s.absolute_expiry_at>now()
 AND p.account_status::text='ACTIVE' AND p.is_active IS TRUE AND p.mfa_method='sms'
 AND EXISTS(SELECT 1 FROM public.custom_mfa_factors f WHERE f.user_id=p_user_id AND f.factor_type='sms' AND f.factor_status='active')
 FOR UPDATE OF a;
 IF NOT FOUND THEN RAISE EXCEPTION 'MFA_EXCHANGE_DENIED' USING ERRCODE='42501'; END IF;

 SELECT * INTO v_proof FROM private.spark_sms_mfa_exchange_proofs
 WHERE proof_hash=p_exchange_hash AND user_id=p_user_id AND session_id=p_session_id
 AND generation=p_old_generation AND consumed_at IS NULL AND expires_at>now() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'MFA_EXCHANGE_DENIED' USING ERRCODE='42501'; END IF;
 SELECT * INTO v_source FROM public.custom_mfa_grants g
 WHERE g.id=v_proof.source_grant_id AND g.user_id=p_user_id AND g.session_id=p_session_id
 AND g.grant_type='login_mfa' AND g.factor_type='sms' AND g.revoked_at IS NOT NULL
 AND g.spark_auth_generation IS NULL AND g.expires_at>now()
 AND g.metadata->>'challenge_id'=v_proof.challenge_id::text;
 IF NOT FOUND THEN RAISE EXCEPTION 'MFA_EXCHANGE_DENIED' USING ERRCODE='42501'; END IF;
 UPDATE private.spark_sms_mfa_exchange_proofs SET consumed_at=now()
 WHERE proof_hash=p_exchange_hash AND consumed_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'MFA_EXCHANGE_DENIED' USING ERRCODE='42501'; END IF;
 INSERT INTO public.custom_mfa_grants(user_id,session_id,grant_type,factor_type,issued_at,expires_at,metadata,purpose,request_id,spark_auth_generation)
 VALUES(p_user_id,p_session_id,'login_mfa','sms',now(),v_source.expires_at,
        COALESCE(v_source.metadata,'{}'::jsonb)||jsonb_build_object('rotation_generation',p_next_generation),
        v_source.purpose,v_source.request_id,p_next_generation);
END;
$$;
REVOKE ALL ON FUNCTION public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text)
 FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text) TO supabase_auth_admin;

DO $check$
BEGIN
 IF has_function_privilege('service_role','public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text)','EXECUTE')
 OR has_function_privilege('anon','public.spark_consume_sms_mfa_exchange_v1(uuid,uuid,uuid,text,bigint,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.spark_consume_sms_mfa_exchange_v1(uuid,uuid,uuid,text,bigint,text)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.spark_consume_sms_mfa_exchange_v1(uuid,uuid,uuid,text,bigint,text)','EXECUTE')
 OR has_function_privilege('service_role','public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text)','EXECUTE')
 OR has_function_privilege('authenticated','public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text)','EXECUTE')
 OR has_function_privilege('anon','public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text)','EXECUTE')
 OR NOT has_function_privilege('supabase_auth_admin','public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text)','EXECUTE')
 THEN RAISE EXCEPTION 'SMS candidate RPC ACL does not match intended isolation'; END IF;
 IF EXISTS(
  SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
  WHERE a.privilege_type='EXECUTE' AND p.oid IN (
   'public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text)'::regprocedure,
   'public.spark_consume_sms_mfa_exchange_v1(uuid,uuid,uuid,text,bigint,text)'::regprocedure,
   'public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text)'::regprocedure)
  AND a.grantee<>p.proowner
  AND NOT (p.oid='public.spark_consume_sms_mfa_exchange_v1(uuid,uuid,uuid,text,bigint,text)'::regprocedure AND a.grantee='service_role'::regrole)
  AND NOT (p.oid='public.spark_activate_sms_mfa_exchange_native_v1(uuid,uuid,bigint,bigint,text)'::regprocedure AND a.grantee='supabase_auth_admin'::regrole)
 ) THEN RAISE EXCEPTION 'Unexpected explicit SMS candidate RPC grant'; END IF;
 IF EXISTS(
  SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
  WHERE c.oid='private.spark_sms_mfa_exchange_proofs'::regclass AND a.grantee<>c.relowner
 ) THEN RAISE EXCEPTION 'Unexpected explicit proof table grant'; END IF;
END $check$;
NOTIFY pgrst,'reload schema';
