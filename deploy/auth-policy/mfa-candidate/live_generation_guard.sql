-- CANDIDATE TEST ONLY: enforce native authentication generation.
-- Do not apply to production until the SMS exchange and all trust layers pass.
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

