-- Supabase Storage uses its own existing database gateway login, distinct
-- from PostgREST's authenticator. Permit only SET ROLE to the already-scoped
-- NOLOGIN/NOBYPASSRLS avatar identity. No inheritance or admin delegation.
DO $guard$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='supabase_storage_admin' AND rolcanlogin AND NOT rolsuper)
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='spark_avatar_worker'
       AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole)
     OR pg_has_role('spark_avatar_worker','service_role','MEMBER')
 THEN RAISE EXCEPTION 'Unexpected Storage or avatar role'; END IF;
END $guard$;
GRANT spark_avatar_worker TO supabase_storage_admin WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;
DO $verify$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_auth_members m
   JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles s ON s.oid=m.member
   WHERE r.rolname='spark_avatar_worker' AND s.rolname='supabase_storage_admin'
     AND m.set_option AND NOT m.inherit_option AND NOT m.admin_option
 ) THEN RAISE EXCEPTION 'Storage SET ROLE scope not verified'; END IF;
END $verify$;
