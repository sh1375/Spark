\set ON_ERROR_STOP on
-- Run only against an empty, disposable PostgreSQL database as its owner.
-- This fixture deliberately does not install or mock over an existing Spark schema.
-- psql -X -v ON_ERROR_STOP=1 -d <isolated-db> -f tests/database/baleMiniAppConfig.sql
BEGIN;
DO $$
BEGIN
  IF to_regnamespace('auth') IS NOT NULL
     OR to_regclass('public.profiles') IS NOT NULL
     OR to_regclass('public.bale_miniapp_config') IS NOT NULL
     OR to_regprocedure('public.get_my_auth_access_state()') IS NOT NULL
     OR to_regprocedure('public.bale_miniapp_settings_v1(jsonb)') IS NOT NULL
  THEN RAISE EXCEPTION 'Use an empty disposable database for this fixture'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
AS $$
  SELECT nullif(coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb->>'sub','')::uuid
$$;
-- Existing production consumers read get_my_auth_access_state()->>'access_level'.
-- This test simulates only that contract, NOT the real authentication mechanism.
CREATE FUNCTION public.get_my_auth_access_state() RETURNS jsonb LANGUAGE sql STABLE
AS $$
  SELECT jsonb_build_object('user_id',auth.uid(),'access_level',
    coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'access_level','BLOCKED'))
$$;
CREATE TABLE public.profiles (user_id uuid PRIMARY KEY, is_admin boolean NOT NULL);
INSERT INTO public.profiles VALUES
  ('00000000-0000-4000-8000-000000000001',true),
  ('00000000-0000-4000-8000-000000000002',false);
GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
-- Mimic Supabase-style broad grants to prove the migration removes direct ACLs.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
\ir ../../supabase/migrations/20261228030100_bale_miniapp_config.sql

DO $$
DECLARE
  role_name text;
  privilege_name text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.bale_miniapp_config'::regclass)
    THEN RAISE EXCEPTION 'RLS missing'; END IF;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    FOREACH privilege_name IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] LOOP
      IF has_table_privilege(role_name,'public.bale_miniapp_config',privilege_name)
        THEN RAISE EXCEPTION 'Direct privilege leaked: % %',role_name,privilege_name; END IF;
    END LOOP;
  END LOOP;
  IF NOT has_function_privilege('authenticated','public.bale_miniapp_settings_v1(jsonb)','EXECUTE')
    OR has_function_privilege('anon','public.bale_miniapp_settings_v1(jsonb)','EXECUTE')
    OR NOT (SELECT prosecdef FROM pg_proc WHERE oid='public.bale_miniapp_settings_v1(jsonb)'::regprocedure)
    THEN RAISE EXCEPTION 'RPC ACL or definer mismatch'; END IF;
END $$;

SET LOCAL ROLE anon;
DO $$ BEGIN
  BEGIN
    PERFORM public.bale_miniapp_settings_v1();
    RAISE EXCEPTION 'Anonymous RPC unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims','{"access_level":"FULL"}',true);
DO $$ BEGIN
  BEGIN
    PERFORM public.bale_miniapp_settings_v1();
    RAISE EXCEPTION 'No actor RPC unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000002","access_level":"FULL"}',true);
DO $$ BEGIN
  BEGIN
    PERFORM public.bale_miniapp_settings_v1();
    RAISE EXCEPTION 'Non-admin RPC unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","access_level":"MFA_PENDING"}',true);
DO $$ BEGIN
  BEGIN
    PERFORM public.bale_miniapp_settings_v1();
    RAISE EXCEPTION 'Restricted admin RPC unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;

SELECT set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000000001","access_level":"FULL"}',true);
DO $$
DECLARE
  actual jsonb;
  sample jsonb := '{"bot_username":"example_bot","target_url":"https://miniapp.example.org/","button_text":"ورود به اسپارک","short_name":"spark"}';
  expected jsonb := jsonb_build_object('configured',true) || sample;
  invalid jsonb;
BEGIN
  actual := public.bale_miniapp_settings_v1();
  IF actual IS DISTINCT FROM '{"configured":false,"bot_username":"","target_url":"","button_text":"باز کردن اسپارک","short_name":""}'::jsonb
    THEN RAISE EXCEPTION 'Unconfigured response mismatch: %',actual; END IF;
  actual := public.bale_miniapp_settings_v1(sample);
  IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Save response mismatch: %',actual; END IF;
  IF public.bale_miniapp_settings_v1() IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Read-after-save mismatch'; END IF;

  FOREACH invalid IN ARRAY ARRAY[
    '[]'::jsonb,
    sample - 'short_name',
    sample || '{"unexpected":true}'::jsonb,
    sample || '{"target_url":123}'::jsonb,
    sample || '{"target_url":"http://miniapp.example.org/"}'::jsonb,
    sample || '{"target_url":"https://user@miniapp.example.org/"}'::jsonb,
    sample || '{"target_url":"https://miniapp.example.org/?token=dummy"}'::jsonb,
    sample || '{"target_url":"https://miniapp.example.org:8443/"}'::jsonb,
    sample || '{"target_url":"https://127.0.0.1/"}'::jsonb,
    sample || '{"bot_username":"foo/bar"}'::jsonb,
    sample || '{"short_name":"../auth"}'::jsonb,
    sample || jsonb_build_object('button_text',repeat('x',21)),
    sample || jsonb_build_object('button_text',E'bad\ntext')
  ] LOOP
    BEGIN
      PERFORM public.bale_miniapp_settings_v1(invalid);
      RAISE EXCEPTION 'Invalid settings were accepted';
    EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  END LOOP;
  IF public.bale_miniapp_settings_v1() IS DISTINCT FROM expected
     THEN RAISE EXCEPTION 'Invalid request modified valid configuration'; END IF;
  BEGIN
    PERFORM * FROM public.bale_miniapp_config;
    RAISE EXCEPTION 'Admin role has unexpected direct table access';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$ BEGIN
  BEGIN
    PERFORM * FROM public.bale_miniapp_config;
    RAISE EXCEPTION 'Service role has unexpected direct table access';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;

DO $$ BEGIN
  IF (SELECT count(*) FROM public.bale_miniapp_config) <> 1
     OR (SELECT updated_by FROM public.bale_miniapp_config WHERE singleton) IS DISTINCT FROM '00000000-0000-4000-8000-000000000001'::uuid
    THEN RAISE EXCEPTION 'Actor or singleton invariant failed'; END IF;
END $$;
SELECT 'BALE_MINIAPP_DB_TEST_OK' AS result;
ROLLBACK;
