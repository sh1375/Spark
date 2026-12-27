-- Staged coordinated migration: mode disabled until the reviewed canonical
-- access evaluator is installed. Preserve the existing evaluator's OID and
-- all existing restrictions; only downgrade FULL for bank SSO sessions.
DO $pre$
DECLARE p record; def text; raw_sha text; normalized_sha text;
BEGIN
 SELECT * INTO p FROM pg_proc WHERE oid=to_regprocedure('private.evaluate_current_auth_access()');
 IF NOT FOUND OR p.prorettype<>'jsonb'::regtype OR p.proretset OR NOT p.prosecdef OR p.provolatile NOT IN ('s','v')
 OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""'] OR p.proowner<>(current_user::regrole)::oid
 OR to_regprocedure('private.spark_bank_sso_base_access_v1()') IS NOT NULL
 OR to_regprocedure('private.has_active_login_sms_mfa_grant_impl(uuid,uuid)') IS NULL
 OR to_regclass('auth.spark_bank_sso_sessions') IS NULL
 THEN RAISE EXCEPTION 'REFUSED: review actual canonical Auth evaluator and native SSO session marker'; END IF;
 def:=pg_get_functiondef(p.oid);
 raw_sha:=encode(sha256(convert_to(rtrim(def,chr(13)||chr(10)),'UTF8')),'hex');
 normalized_sha:=encode(sha256(convert_to(replace(rtrim(def,chr(13)||chr(10)),chr(13)||chr(10),chr(10)),'UTF8')),'hex');
 IF normalized_sha IS DISTINCT FROM 'b8bad8049fac2d4a970d49fc43bb43c062d1887994ca1338f6eb947f00285bc6'
 OR raw_sha NOT IN ('b8bad8049fac2d4a970d49fc43bb43c062d1887994ca1338f6eb947f00285bc6','30322ae6def83d5b822168c0eec25611e6c2e897abac29c8f0c954d54915af42')
 THEN RAISE EXCEPTION 'REFUSED: canonical evaluator fingerprint changed; review actual schema before enabling SSO'; END IF;
 IF strpos(def,'CREATE OR REPLACE FUNCTION private.evaluate_current_auth_access()')<>1
 OR strpos(p.prosrc,'private.evaluate_current_auth_access(')>0
 THEN RAISE EXCEPTION 'REFUSED: unexpected evaluator structure'; END IF;
 EXECUTE replace(def,'CREATE OR REPLACE FUNCTION private.evaluate_current_auth_access()','CREATE OR REPLACE FUNCTION private.spark_bank_sso_base_access_v1()');
END
$pre$;
REVOKE ALL ON FUNCTION private.spark_bank_sso_base_access_v1() FROM PUBLIC, anon, authenticated, service_role,supabase_auth_admin;
CREATE OR REPLACE FUNCTION auth.spark_bank_sso_local_mfa_ready(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
 SELECT EXISTS(
  SELECT 1 FROM public.profiles p
  WHERE p.user_id=p_user_id AND p.is_active IS TRUE AND p.account_status::text='ACTIVE'
   AND ((p.mfa_method='sms' AND EXISTS(SELECT 1 FROM public.custom_mfa_factors f WHERE f.user_id=p_user_id AND f.factor_type='sms' AND f.factor_status='active'))
     OR (p.mfa_method IS DISTINCT FROM 'sms' AND EXISTS(SELECT 1 FROM auth.mfa_factors f WHERE f.user_id=p_user_id AND f.factor_type::text='totp' AND f.status::text='verified')))
 )
$$;
REVOKE ALL ON FUNCTION auth.spark_bank_sso_local_mfa_ready(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.spark_bank_sso_local_mfa_ready(uuid) TO supabase_auth_admin;

CREATE OR REPLACE FUNCTION private.evaluate_current_auth_access()
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=''
AS $$
DECLARE v jsonb:=private.spark_bank_sso_base_access_v1(); uid uuid:=auth.uid(); sid uuid; method text; completed boolean:=false;
BEGIN
 IF v->>'access_level' IS DISTINCT FROM 'FULL' THEN RETURN v; END IF;
 IF uid IS NULL THEN RETURN v||jsonb_build_object('access_level','BLOCKED','reason_code','SESSION_INVALID','next_step','login','is_admin',false,'permissions','{}'::jsonb); END IF;
 BEGIN sid:=(auth.jwt()->>'session_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN RETURN v||jsonb_build_object('access_level','BLOCKED','reason_code','SESSION_INVALID','next_step','login','is_admin',false,'permissions','{}'::jsonb); END;
 IF sid IS NULL THEN RETURN v||jsonb_build_object('access_level','BLOCKED','reason_code','SESSION_INVALID','next_step','login','is_admin',false,'permissions','{}'::jsonb); END IF;
 IF NOT EXISTS(SELECT 1 FROM auth.spark_bank_sso_sessions s WHERE s.session_id=sid AND s.user_id=uid) THEN RETURN v; END IF;
 IF NOT auth.spark_bank_sso_local_mfa_ready(uid) THEN RETURN v||jsonb_build_object('access_level','RESTRICTED','reason_code','MFA_ENROLLMENT_REQUIRED','next_step','enroll_mfa','mfa_required',true,'is_admin',false,'permissions','{}'::jsonb); END IF;
 SELECT p.mfa_method INTO method FROM public.profiles p WHERE p.user_id=uid AND p.is_active IS TRUE;
 IF method='sms' THEN
   completed:=private.has_active_login_sms_mfa_grant_impl(uid,sid);
 ELSE
   completed:=(auth.jwt()->>'aal'='aal2') AND EXISTS(SELECT 1 FROM auth.sessions s WHERE s.id=sid AND s.user_id=uid AND s.aal::text='aal2');
 END IF;
 IF completed IS TRUE THEN RETURN v; END IF;
 RETURN v||jsonb_build_object('access_level','RESTRICTED','reason_code','MFA_CHALLENGE_REQUIRED','mfa_required',true,
   'next_step',CASE WHEN method='sms' THEN 'verify_custom_mfa' ELSE 'verify_mfa' END,'is_admin',false,'permissions','{}'::jsonb);
END
$$;
-- CREATE OR REPLACE preserves the original permission and OID. Do not grant the
-- previous evaluator directly; only its canonical wrapper may call it.

-- Preserve the reviewed original planner contract; Mobinet's canonical gate is VOLATILE.
DO $volatility$
BEGIN
 IF (SELECT provolatile FROM pg_proc WHERE oid=to_regprocedure('private.spark_bank_sso_base_access_v1()'))='s' THEN
   ALTER FUNCTION private.evaluate_current_auth_access() STABLE;
 END IF;
END $volatility$;
