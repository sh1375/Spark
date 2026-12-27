-- Scoped avatar JWTs must be able to enter the existing PostgREST pre-request
-- gate. The gate returns void, checks user-session liveness only for
-- authenticated user JWTs, and is SECURITY DEFINER with a fixed search_path.
-- This is not a grant to any user table or session-management operation.
DO $guard$
DECLARE f regprocedure := to_regprocedure('public.spark_assert_live_session_v1()');
BEGIN
  IF f IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_proc WHERE oid=f
      AND prosecdef AND provolatile='s' AND prorettype='void'::regtype
      AND strpos(prosrc, 'auth.jwt()')>0
      AND strpos(prosrc, 'spark_session_is_live_v1()')>0
      AND strpos(prosrc, 'authenticated')>0
  ) THEN RAISE EXCEPTION 'Unexpected PostgREST session gate; review required'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='spark_avatar_worker'
       AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole)
     OR NOT pg_has_role('authenticator','spark_avatar_worker','MEMBER')
     OR pg_has_role('spark_avatar_worker','service_role','MEMBER')
  THEN RAISE EXCEPTION 'Unsafe avatar role'; END IF;
END $guard$;
GRANT EXECUTE ON FUNCTION public.spark_assert_live_session_v1() TO spark_avatar_worker;
DO $verify$
BEGIN
 IF NOT has_function_privilege('spark_avatar_worker','public.spark_assert_live_session_v1()','EXECUTE')
    OR has_table_privilege('spark_avatar_worker','auth.users','SELECT')
 THEN RAISE EXCEPTION 'Unsafe avatar gate grant'; END IF;
END $verify$;
NOTIFY pgrst, 'reload schema';
