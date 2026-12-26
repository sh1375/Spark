-- Staged coordinated native generation cutover; NOT an automatic migration.
-- Requires explicit operator approval and a stopped public ingress, reviewed
-- image, tested rollback plan, and a single enclosing DB transaction.
-- No fixture marker, test RPC, user seed or historical DDL included.
SET LOCAL lock_timeout='10s';
SET LOCAL statement_timeout='120s';
DO $prereq$
DECLARE a smallint;
BEGIN
 IF current_setting('spark.mfa_generation_cutover',true) IS DISTINCT FROM 'approved'
 THEN RAISE EXCEPTION 'REFUSED: coordinated generation cutover not approved'; END IF;
 SELECT attnum INTO a FROM pg_attribute WHERE attrelid='auth.sessions'::regclass
 AND attname='spark_auth_generation' AND atttypid='bigint'::regtype AND attnotnull AND NOT attisdropped;
 IF a IS NULL OR NOT EXISTS(
 SELECT 1 FROM pg_attrdef d WHERE d.adrelid='auth.sessions'::regclass AND d.adnum=a
 AND pg_get_expr(d.adbin,d.adrelid) IN ('0','0::bigint','(0)::bigint','''0''::bigint'))
 OR NOT EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid='auth.sessions'::regclass
 AND c.contype='c' AND c.convalidated AND c.conkey=ARRAY[a]
 AND regexp_replace(pg_get_constraintdef(c.oid),'[[:space:]()]','','g')='CHECKspark_auth_generation>=0')
 THEN RAISE EXCEPTION 'Exact native generation migration prerequisite missing'; END IF;
 IF EXISTS(SELECT 1 FROM auth.sessions WHERE spark_auth_generation<>0)
 THEN RAISE EXCEPTION 'Cutover cannot begin after generation issuance'; END IF;
 IF to_regclass('private.spark_sms_mfa_exchange_proofs') IS NOT NULL
 OR EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.custom_mfa_grants'::regclass
  AND attname='spark_auth_generation' AND NOT attisdropped)
 THEN RAISE EXCEPTION 'Partial prior cutover exists; inspect before proceeding'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid='public.spark_session_is_live_v1()'::regprocedure
 AND p.prosecdef AND p.provolatile='s' AND p.prorettype='boolean'::regtype
 AND p.proconfig=ARRAY['search_path=""']
 AND replace(p.prosrc,chr(13)||chr(10),chr(10))=$old_guard$
DECLARE
  v_claims jsonb := auth.jwt();
  v_user uuid := auth.uid();
  v_sid uuid;
BEGIN
  IF v_claims->>'role' IS DISTINCT FROM 'authenticated' OR v_user IS NULL THEN
    RETURN false;
  END IF;
  BEGIN
    v_sid := (v_claims->>'session_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN RETURN false;
  END;
  IF v_sid IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.sessions s
    JOIN auth.users u ON u.id=s.user_id
    WHERE s.id=v_sid AND s.user_id=v_user
      AND (s.not_after IS NULL OR s.not_after>statement_timestamp())
      AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp())
  ) THEN RETURN false; END IF;
  -- Allow legitimate restricted onboarding to continue through the existing
  -- canonical app gate. Never grant FULL access with this check.
  IF EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.user_id=v_user AND (
      p.account_status::text IN ('SUSPENDED','REJECTED','REGISTRATION_REJECTED','DISABLED','DELETED')
      OR (p.account_status::text='ACTIVE' AND p.is_active IS NOT TRUE)
    )
  ) THEN RETURN false; END IF;
  -- Explicit revocation remains effective even when idle timeout monitoring is disabled.
  IF EXISTS (
    SELECT 1 FROM public.session_security_state s
    WHERE s.session_id=v_sid AND s.user_id=v_user AND s.revoked_at IS NOT NULL
  ) THEN RETURN false; END IF;
  RETURN true;
END;
$old_guard$)
 THEN RAISE EXCEPTION 'Prior live guard differs from reviewed source'; END IF;
 IF EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid IN
 ('public.spark_session_is_live_v1()'::regprocedure,
  'public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text)'::regprocedure,
  'private.has_active_login_sms_mfa_grant_impl(uuid,uuid)'::regprocedure)
 AND (NOT p.prosecdef OR p.proowner<>(current_user::regrole)::oid
 OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""']))
 THEN RAISE EXCEPTION 'Migration role/SECURITY DEFINER owner configuration differs from reviewed prerequisites'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_db_role_setting s CROSS JOIN LATERAL unnest(s.setconfig) cfg
 WHERE s.setrole='authenticator'::regrole AND s.setdatabase IN (0,(SELECT oid FROM pg_database WHERE datname=current_database()))
 AND cfg='pgrst.db_pre_request=public.spark_assert_live_session_v1')
 THEN RAISE EXCEPTION 'PostgREST live guard pre-request missing'; END IF;
END
$prereq$;
-- Prevent concurrent generation issuance between preconditions and publication.
LOCK TABLE auth.sessions IN SHARE ROW EXCLUSIVE MODE;
DO $prereq$
BEGIN
 IF EXISTS(SELECT 1 FROM auth.sessions WHERE spark_auth_generation<>0)
 THEN RAISE EXCEPTION 'Concurrent generation issuance during cutover'; END IF;
END $prereq$;

CREATE TEMP TABLE mfa_cutover_reviewed_fingerprints(signature text PRIMARY KEY, normalized_sha text NOT NULL, raw_sha text) ON COMMIT DROP;
INSERT INTO mfa_cutover_reviewed_fingerprints VALUES
 ('private.evaluate_current_auth_access_legacy()','8538a2569f29bb5f42dfb3948dd0062990c731123ba77cffd2d44df290b129f8',NULL),
 ('private.evaluate_current_auth_access()','b8bad8049fac2d4a970d49fc43bb43c062d1887994ca1338f6eb947f00285bc6','30322ae6def83d5b822168c0eec25611e6c2e897abac29c8f0c954d54915af42'),
 ('private.get_my_auth_access_state_v3()','a1785cfc7e9a129d7e60048d3996e241bccf65081aa8b8f59449c55fabed805c',NULL),
 ('public.get_my_auth_access_state_v3()','9ed568810cf0c68e3d05a862c13a0846fdbbc5160cd24eaf977245d1d2fd258d',NULL),
 ('private.begin_mfa_method_switch_impl(text)','570414d2f9400c7b92ce432177639c67a693e8284300ca84fcc4d40073479162','ccf07f2bbcf274aaf6df66efdfd5b1dbc641ab3d1ab3151a24744e2f23091637'),
 ('public.begin_mfa_method_switch(text)','5c99fece0bf7265ceec198a243fa504650223a59aa0f029fdadbe8c36b3be0a0','a67b3d3dbb7abc8df50ca46781a5cb63a61a15c2e7c8afb4ceb0d7e000cc3ff1'),
 ('private.confirm_mfa_method_switch_current_impl(uuid)','6e1cd821943a74c44d490bb0ffe0490e02d47c5d6295e23e2543960e3b3e7ca4','132d47905f583493ca99eb05e38bf5057bf0dbb2cc41eb0b99df5ff0385f76af'),
 ('public.confirm_mfa_method_switch_current(uuid)','d4d490701c75655285de60216925fbd93262836a0ac3ba961fae2d746a9e3a43','8af85745d993df590f21cecec3221e96707d847aa302471efd126556fb0ca00a'),
 ('public.consume_mfa_challenge_rate_limit(uuid,uuid,text,integer,integer,integer,integer)','e7737e2a41cab6e3c0f18fd774d2fcd9bbd4bb1c28053d321f9bd8558d785cd5',NULL),
 ('public.enroll_sms_factor_from_auth_phone(uuid,text)','98388f57a28a43a2fb494653e6425e41d3c7c87c2a77f786d82aeae4ee961e02',NULL),
 ('public.get_custom_mfa_readiness()','c66ff46e85ad397cfad5f512e0870cf621cd3ef6b9a003929d72e790815c940e','2742548eb5c71e9ea0691f9d0b69bec8f7a6057c0bc8d37a5c9a6c8053d15410'),
 ('public.guard_canonical_mfa_method()','417951ff8ffe674f6fa27bf955ee66c0a9691e52ccfa0f019681f8882cac24dd','7af777ac62dfb2af12766aaad9c8ae54bc7f7b56e12079075f725f6e4019778d'),
 ('public.spark_realtime_authorize_v1()','fe894ffbfeb4619de3ca45fe046e8be6a26b39d9729b43a1e938d30e373182cf',NULL),
 ('public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text)','345a9c316f2e737cb0f4b7801dbcb8e30b8d4da3423ce918c4eff9d9cebc278a','d582bccc26793ff463fa7d916bef389ffde249f63a30a2d187303138655d31cf'),
 ('private.has_active_login_sms_mfa_grant_impl(uuid,uuid)','dd72e2a7905fd4bc1aa595da40fd7f69671b206a2097ded145457e09c78af587',NULL),
 ('public.create_sms_mfa_challenge_v3(uuid,uuid,text,text,text)','945ea78ac076c76fb3f797450416ef8bbe71749c1a9e9ec6f5f6d3abceb55fa1',NULL),
 ('public.has_active_login_sms_mfa_grant(uuid,uuid)','3aee3a1253483f7ac55328595f2d8fb3ca74486eb36cb8e6bae52d519e264a51',NULL);
-- Snapshot exact bytes and existing ownership/security settings of reviewed
-- functions. No function body or user data is emitted.
CREATE TEMP TABLE mfa_cutover_reviewed_snapshot ON COMMIT DROP AS
SELECT f.signature, f.normalized_sha, f.raw_sha, p.oid, p.proowner,p.prosecdef,p.proconfig,p.proacl,
  encode(sha256(convert_to(rtrim(pg_get_functiondef(p.oid),chr(13)||chr(10)),'UTF8')),'hex') actual_raw,
  encode(sha256(convert_to(replace(rtrim(pg_get_functiondef(p.oid),chr(13)||chr(10)),chr(13)||chr(10),chr(10)),'UTF8')),'hex') actual_normalized
FROM mfa_cutover_reviewed_fingerprints f LEFT JOIN pg_proc p ON p.oid=to_regprocedure(f.signature);
DO $reviewed$
DECLARE bad text;
BEGIN
 SELECT string_agg(signature,', ' ORDER BY signature) INTO bad FROM mfa_cutover_reviewed_snapshot
 WHERE oid IS NULL OR actual_normalized IS DISTINCT FROM normalized_sha
 OR (actual_raw IS DISTINCT FROM normalized_sha AND actual_raw IS DISTINCT FROM raw_sha);
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'Exact reviewed definition mismatch: %',bad; END IF;
END
$reviewed$;

-- Generation-aware native session guard (reviewed isolated candidate).
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='auth.sessions'::regclass AND attname='spark_auth_generation' AND atttypid='bigint'::regtype AND attnotnull AND NOT attisdropped) THEN
  RAISE EXCEPTION 'Candidate native auth generation column not installed';
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.spark_session_is_live_v1()
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
DECLARE
  v_claims jsonb := auth.jwt();
  v_user uuid := auth.uid();
  v_sid uuid;
  v_generation bigint := 0;
BEGIN
  IF v_claims->>'role' IS DISTINCT FROM 'authenticated' OR v_user IS NULL THEN
    RETURN false;
  END IF;
  BEGIN
    v_sid := (v_claims->>'session_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN RETURN false;
  END;
  -- Legacy tokens may omit the generation only while the native value is zero.
  IF v_claims ? 'spark_auth_generation' THEN
    IF jsonb_typeof(v_claims->'spark_auth_generation') IS DISTINCT FROM 'number'
       OR NOT ((v_claims->>'spark_auth_generation') ~ '^(0|[1-9][0-9]{0,18})$')
    THEN RETURN false; END IF;
    BEGIN
      v_generation := (v_claims->>'spark_auth_generation')::bigint;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN false; END;
  END IF;
  IF v_sid IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.sessions s
    JOIN auth.users u ON u.id=s.user_id
    WHERE s.id=v_sid AND s.user_id=v_user
      AND s.spark_auth_generation=v_generation
      AND (s.not_after IS NULL OR s.not_after>statement_timestamp())
      AND (u.banned_until IS NULL OR u.banned_until<=statement_timestamp())
  ) THEN RETURN false; END IF;
  -- Allow legitimate restricted onboarding to continue through the existing
  -- canonical app gate. Never grant FULL access with this check.
  IF EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.user_id=v_user AND (
      p.account_status::text IN ('SUSPENDED','REJECTED','REGISTRATION_REJECTED','DISABLED','DELETED')
      OR (p.account_status::text='ACTIVE' AND p.is_active IS NOT TRUE)
    )
  ) THEN RETURN false; END IF;
  -- Explicit revocation remains effective even when idle timeout monitoring is disabled.
  IF EXISTS (
    SELECT 1 FROM public.session_security_state s
    WHERE s.session_id=v_sid AND s.user_id=v_user AND s.revoked_at IS NOT NULL
  ) THEN RETURN false; END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.spark_session_is_live_v1() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.spark_session_is_live_v1() TO authenticated;


-- Generation-bound SMS exchange, coordinated with the immutable native issuer.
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


-- Every reviewed definition other than the explicitly replaced grant predicate
-- must remain byte identical; consume's body remains exact but its ACL changes.
DO $preserve$
DECLARE bad text;
BEGIN
 SELECT string_agg(old.signature,', ' ORDER BY old.signature) INTO bad
 FROM mfa_cutover_reviewed_snapshot old LEFT JOIN pg_proc p ON p.oid=to_regprocedure(old.signature)
 WHERE old.signature<>'private.has_active_login_sms_mfa_grant_impl(uuid,uuid)'
 AND (p.oid IS DISTINCT FROM old.oid OR p.proowner IS DISTINCT FROM old.proowner
 OR p.prosecdef IS DISTINCT FROM old.prosecdef OR p.proconfig IS DISTINCT FROM old.proconfig
 OR (old.signature<>'public.consume_sms_mfa_challenge_v3(uuid,uuid,uuid,text)' AND p.proacl IS DISTINCT FROM old.proacl)
 OR encode(sha256(convert_to(rtrim(pg_get_functiondef(p.oid),chr(13)||chr(10)),'UTF8')),'hex') IS DISTINCT FROM old.actual_raw);
 IF bad IS NOT NULL THEN RAISE EXCEPTION 'Reviewed definition or ACL unexpectedly changed: %',bad; END IF;
 IF EXISTS(SELECT 1 FROM mfa_cutover_reviewed_snapshot old JOIN pg_proc p ON p.oid=to_regprocedure(old.signature)
 WHERE old.signature='private.has_active_login_sms_mfa_grant_impl(uuid,uuid)' AND
 (p.proowner IS DISTINCT FROM old.proowner OR p.prosecdef IS DISTINCT FROM old.prosecdef
 OR p.proconfig IS DISTINCT FROM old.proconfig OR p.proacl IS DISTINCT FROM old.proacl))
 THEN RAISE EXCEPTION 'Grant predicate security metadata unexpectedly changed'; END IF;
 IF has_function_privilege('anon','public.spark_session_is_live_v1()','EXECUTE')
 OR has_function_privilege('service_role','public.spark_session_is_live_v1()','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.spark_session_is_live_v1()','EXECUTE')
 THEN RAISE EXCEPTION 'Generation guard ACL differs from existing intended policy'; END IF;
 IF EXISTS(SELECT 1 FROM (VALUES ('anon'),('authenticated'),('service_role'),('supabase_auth_admin')) r(name)
 WHERE has_table_privilege(r.name,'private.spark_sms_mfa_exchange_proofs','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
 THEN RAISE EXCEPTION 'Proof table effective role access not isolated'; END IF;
 IF pg_has_role('supabase_auth_admin','service_role','MEMBER') OR pg_has_role('supabase_auth_admin','authenticated','MEMBER')
 OR pg_has_role('supabase_auth_admin','anon','MEMBER')
 THEN RAISE EXCEPTION 'Native issuer unexpectedly inherits application role'; END IF;
END
$preserve$;
-- Schema and config notifications are delivered only on COMMIT.
NOTIFY pgrst,'reload schema';
NOTIFY pgrst,'reload config';
