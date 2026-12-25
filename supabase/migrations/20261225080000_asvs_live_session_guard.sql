-- ASVS 7.4.1/7.4.2: reject already-issued JWTs for terminated native Auth sessions
-- at REST and Storage/RLS boundaries, independent of JWT expiry.
-- Apply atomically after validating existing PostgREST configuration.
BEGIN;
CREATE OR REPLACE FUNCTION public.spark_session_is_live_v1()
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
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
$$;
REVOKE ALL ON FUNCTION public.spark_session_is_live_v1() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.spark_session_is_live_v1() TO authenticated;

CREATE OR REPLACE FUNCTION public.spark_assert_live_session_v1()
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF auth.jwt()->>'role'='authenticated' AND NOT public.spark_session_is_live_v1() THEN
    RAISE EXCEPTION 'SESSION_TERMINATED' USING ERRCODE='PT401';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.spark_assert_live_session_v1() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.spark_assert_live_session_v1() TO anon, authenticated, service_role;

-- Do not silently override an unrelated existing database pre-request hook.
DO $$
DECLARE cfg text;
BEGIN
  FOR cfg IN SELECT setting
    FROM pg_db_role_setting s
    CROSS JOIN LATERAL unnest(s.setconfig) AS u(setting)
    WHERE s.setrole IN (0,'authenticator'::regrole)
      AND s.setdatabase IN (0,(SELECT oid FROM pg_database WHERE datname=current_database()))
      AND setting LIKE 'pgrst.db_pre_request=%'
  LOOP
    IF cfg NOT IN ('pgrst.db_pre_request=','pgrst.db_pre_request=public.spark_assert_live_session_v1') THEN
      RAISE EXCEPTION 'Existing PostgREST pre-request hook must be chained before deployment';
    END IF;
  END LOOP;
END $$;
ALTER ROLE authenticator SET pgrst.db_pre_request='public.spark_assert_live_session_v1';

-- PostgREST pre-request covers every RPC, including SECURITY DEFINER. Storage
-- and Realtime do not use PostgREST, so also intersect existing permissive
-- RLS policies for authenticated clients. No grants or permissive policies added.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relrowsecurity AND c.relkind IN ('r','p')
      AND (n.nspname='public' OR (n.nspname='storage' AND c.relname IN ('objects','buckets')))
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS spark_live_session_v1 ON %I.%I',r.nspname,r.relname);
    EXECUTE format('CREATE POLICY spark_live_session_v1 ON %I.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.spark_session_is_live_v1())) WITH CHECK ((SELECT public.spark_session_is_live_v1()))',r.nspname,r.relname);
  END LOOP;
END $$;

NOTIFY pgrst,'reload config';
NOTIFY pgrst,'reload schema';
COMMIT;
