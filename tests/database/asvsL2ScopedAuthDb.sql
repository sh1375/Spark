\set ON_ERROR_STOP 1
-- Disposable fixture only: all role creation and records roll back.
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA private;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,phone text,email_confirmed_at timestamptz,phone_confirmed_at timestamptz,deleted_at timestamptz,raw_app_meta_data jsonb,encrypted_password text);
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,normalized_username text,normalized_email text);
CREATE TABLE public.auth_security_settings(id integer PRIMARY KEY,session_management_enabled boolean,session_idle_timeout_minutes integer,session_absolute_lifetime_minutes integer);
CREATE FUNCTION public.get_public_login_methods() RETURNS TABLE(username_login boolean,email_login boolean,phone_login boolean) LANGUAGE sql AS 'SELECT true,true,false';
CREATE FUNCTION public.get_phone_auth_config() RETURNS TABLE(allowed_origins text[],pepper text) LANGUAGE sql SECURITY DEFINER AS $$ SELECT ARRAY['https://fixture.invalid'], 'synthetic-only'::text $$;
CREATE FUNCTION public.record_auth_failure(uuid,text,text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $ BEGIN RETURN; END $;
CREATE FUNCTION public.resolve_phone_password_login_v1(text) RETURNS TABLE(user_id uuid) LANGUAGE sql SECURITY DEFINER AS 'SELECT null::uuid WHERE false';
CREATE FUNCTION public.authorize_password_gateway_session_v1(uuid,uuid,text,text,text) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT false';
CREATE FUNCTION public.register_session_security_state_v2(uuid,uuid,integer,integer,text,text) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT false';
CREATE FUNCTION public.record_session_connection_service_v1(uuid,uuid,jsonb) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $ BEGIN RETURN; END $;
CREATE FUNCTION public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS 'SELECT false';
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
INSERT INTO auth.users VALUES ('11111111-1111-1111-1111-111111111111','fixture@example.invalid',null,now(),null,null,'{"private":"not-needed"}','synthetic-hash');
INSERT INTO public.profiles VALUES ('11111111-1111-1111-1111-111111111111','synthetic','fixture@example.invalid');
INSERT INTO public.auth_security_settings VALUES (1,true,15,480);
\ir ../../supabase/migrations/20261226190001_native_password_code_gateway.sql
\ir ../../supabase/migrations/20261227110000_native_sms_code_handoff.sql
\ir ../../supabase/migrations/20261227123000_native_account_flow_grants.sql
\ir ../../supabase/migrations/20261227170000_asvs_l2_scoped_auth_database.sql

DO $test$
DECLARE r text;
BEGIN
 FOREACH r IN ARRAY ARRAY['spark_password_gateway','spark_account_flow','spark_sms_handoff'] LOOP
  ASSERT NOT pg_has_role(r,'service_role','MEMBER');
  ASSERT NOT has_schema_privilege(r,'private','USAGE');
  ASSERT NOT has_schema_privilege(r,'auth','USAGE');
  ASSERT NOT has_table_privilege(r,'auth.users','SELECT');
  ASSERT NOT has_table_privilege(r,'private.spark_native_sms_codes','SELECT');
 END LOOP;
 ASSERT NOT has_schema_privilege('authenticated','spark_worker_api','USAGE');
 ASSERT NOT has_function_privilege('anon','spark_worker_api.password_auth_identity(uuid)','EXECUTE');
 ASSERT NOT has_function_privilege('spark_account_flow','spark_worker_api.sms_consume(text,text,text)','EXECUTE');
 ASSERT NOT has_function_privilege('spark_sms_handoff','spark_worker_api.password_auth_identity(uuid)','EXECUTE');
END $test$;
SET LOCAL ROLE spark_password_gateway;
DO $test$
BEGIN
 ASSERT (SELECT user_id FROM spark_worker_api.password_resolve_profile('username','synthetic'))='11111111-1111-1111-1111-111111111111';
 ASSERT (SELECT email FROM spark_worker_api.password_auth_identity('11111111-1111-1111-1111-111111111111'))='fixture@example.invalid';
 ASSERT (SELECT username_login FROM spark_worker_api.password_login_methods());
 ASSERT (SELECT session_idle_timeout_minutes FROM spark_worker_api.password_session_settings())=15;
 PERFORM spark_worker_api.password_context_write(repeat('a',64),repeat('b',64),'username','11111111-1111-1111-1111-111111111111',repeat('c',64),repeat('d',64));
 ASSERT (SELECT count(*) FROM spark_worker_api.password_context_read(repeat('a',64),repeat('x',64)))=0;
 ASSERT (SELECT count(*) FROM spark_worker_api.password_context_read(repeat('a',64),repeat('b',64)))=1;
 BEGIN PERFORM 1 FROM auth.users; RAISE EXCEPTION 'Raw identity read accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $test$;
RESET ROLE;
SET LOCAL ROLE spark_account_flow;
DO $test$
DECLARE l uuid:='22222222-2222-2222-2222-222222222222'; c uuid:='33333333-3333-3333-3333-333333333333';
BEGIN
 ASSERT spark_worker_api.account_start(repeat('a',64),repeat('b',43),'register');
 ASSERT spark_worker_api.account_redeem(repeat('b',43),repeat('c',43),'register');
 ASSERT NOT spark_worker_api.account_redeem(repeat('b',43),repeat('d',43),'register');
 ASSERT NOT spark_worker_api.account_reserve(repeat('c',43),'register','request',null,null);
 ASSERT spark_worker_api.account_reserve(repeat('c',43),'register','request',null,l);
 ASSERT NOT spark_worker_api.account_reserve(repeat('c',43),'register','request',null,c);
 ASSERT NOT spark_worker_api.account_finish(repeat('c',43),l,'done',null);
 ASSERT spark_worker_api.account_finish(repeat('c',43),l,'challenge',c);
 PERFORM spark_worker_api.account_release(repeat('c',43),l);
 ASSERT spark_worker_api.account_reserve(repeat('c',43),'register','verify',c,l);
 ASSERT spark_worker_api.account_finish(repeat('c',43),l,'done',null);
 PERFORM spark_worker_api.account_release(repeat('c',43),l);
 ASSERT NOT spark_worker_api.account_reserve(repeat('c',43),'register','request',null,l);
END $test$;
RESET ROLE;
SET LOCAL ROLE spark_sms_handoff;
DO $test$
BEGIN
 PERFORM spark_worker_api.sms_issue(repeat('a',43),repeat('b',43),repeat('c',43),repeat('i',16),repeat('x',32));
 ASSERT (SELECT count(*) FROM spark_worker_api.sms_consume(repeat('a',43),repeat('b',43),repeat('d',43)))=0;
 ASSERT (SELECT count(*) FROM spark_worker_api.sms_consume(repeat('a',43),repeat('b',43),repeat('c',43)))=1;
 ASSERT (SELECT count(*) FROM spark_worker_api.sms_consume(repeat('a',43),repeat('b',43),repeat('c',43)))=0;
END $test$;
RESET ROLE;
ROLLBACK;
