\set ON_ERROR_STOP on
-- Run only against a fresh synthetic database; no provider calls.
BEGIN;
DO $$ BEGIN
 IF to_regnamespace('auth') IS NOT NULL OR to_regclass('public.social_channel_configs') IS NOT NULL OR to_regnamespace('spark_bale_poll') IS NOT NULL THEN RAISE EXCEPTION 'USE_EMPTY_SYNTHETIC_DB'; END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
INSERT INTO auth.users VALUES('10000000-0000-4000-8000-000000000001');
CREATE TABLE public.social_channel_configs(channel text PRIMARY KEY,bot_token text,is_active boolean,bot_username text);
INSERT INTO public.social_channel_configs VALUES('bale','fixture',false,'test_bot');
CREATE TABLE public.fixture_bale_nonces(nonce text PRIMARY KEY, chat_id text);
CREATE FUNCTION public.consume_bale_link_nonce_service(nonce text, chat text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
 IF nonce=repeat('b',64) THEN RAISE EXCEPTION 'synthetic binding failure'; END IF;
 INSERT INTO public.fixture_bale_nonces VALUES(nonce,chat) ON CONFLICT DO NOTHING;
 RETURN jsonb_build_object('ok',FOUND);
END $$;
\ir ../../supabase/migrations/20261228031500_bale_polling_receiver.sql
DO $test$
DECLARE actor uuid; v jsonb; rev bigint; lease uuid; first jsonb; replay jsonb;
BEGIN
 IF has_table_privilege('authenticated','spark_bale_poll.state','SELECT') OR has_table_privilege('service_role','spark_bale_poll.state','SELECT')
   OR has_function_privilege('anon','public.spark_bale_poll_claim_service()','EXECUTE')
   OR has_function_privilege('authenticated','public.spark_bale_poll_apply_service(uuid,jsonb)','EXECUTE') THEN RAISE EXCEPTION 'POLL_ACL_FAILED'; END IF;
 SELECT id INTO actor FROM auth.users LIMIT 1;
 IF actor IS NULL OR NOT EXISTS(SELECT 1 FROM public.social_channel_configs WHERE channel='bale') THEN RAISE EXCEPTION 'SYNTHETIC_BALE_FIXTURE_REQUIRED'; END IF;
 UPDATE public.social_channel_configs SET bot_token='123:synthetic-test-not-real-token',is_active=true WHERE channel='bale';
 v:=public.spark_bale_poll_config_service('status');rev:=(v->>'revision')::bigint;
 IF (v->>'enabled')::boolean IS DISTINCT FROM false THEN RAISE EXCEPTION 'POLL_DEFAULT_NOT_DISABLED'; END IF;
 v:=public.spark_bale_poll_config_service('enable',actor,rev);
 first:=public.spark_bale_poll_claim_service();lease:=(first->>'lease_id')::uuid;
 IF first->>'state'<>'claimed' OR lease IS NULL OR first->'offset'<>'null'::jsonb THEN RAISE EXCEPTION 'CLAIM_FAILED'; END IF;
 IF public.spark_bale_poll_claim_service()->>'state'<>'busy' THEN RAISE EXCEPTION 'CONCURRENT_CLAIM_ALLOWED'; END IF;
 v:=public.spark_bale_poll_apply_service(lease,'[{"update_id":5,"command":"ignore"}]');
 IF v<>'[]'::jsonb OR NOT EXISTS(SELECT 1 FROM spark_bale_poll.state WHERE next_offset=6) THEN RAISE EXCEPTION 'CURSOR_FAILED'; END IF;
 PERFORM public.spark_bale_poll_finish_service(lease,'ready');
 UPDATE spark_bale_poll.state SET last_attempt=NULL WHERE singleton;
 first:=public.spark_bale_poll_claim_service();lease:=(first->>'lease_id')::uuid;
 IF first->>'offset'<>'6' THEN RAISE EXCEPTION 'CURSOR_NOT_DURABLE'; END IF;
 replay:=public.spark_bale_poll_apply_service(lease,'[{"update_id":5,"command":"start","chat_id":"123"}]');
 IF replay<>'[]'::jsonb THEN RAISE EXCEPTION 'REPLAY_NOT_IGNORED'; END IF;
 v:=public.spark_bale_poll_apply_service(lease,jsonb_build_array(jsonb_build_object('update_id',6,'command','link','chat_id','123','nonce',repeat('a',64))));
 IF v#>>'{0,reply}'<>'linked' OR NOT EXISTS(SELECT FROM public.fixture_bale_nonces WHERE nonce=repeat('a',64) AND chat_id='123') OR NOT EXISTS(SELECT FROM spark_bale_poll.state WHERE next_offset=7) THEN RAISE EXCEPTION 'ATOMIC_LINK_FAILED'; END IF;
 BEGIN
   PERFORM public.spark_bale_poll_apply_service(lease,jsonb_build_array(jsonb_build_object('update_id',7,'command','link','chat_id','123','nonce',repeat('b',64))));
   RAISE EXCEPTION 'expected synthetic binding failure missing';
 EXCEPTION WHEN OTHERS THEN IF SQLERRM<>'synthetic binding failure' THEN RAISE; END IF; END;
 IF NOT EXISTS(SELECT FROM spark_bale_poll.state WHERE next_offset=7) OR EXISTS(SELECT FROM public.fixture_bale_nonces WHERE nonce=repeat('b',64)) THEN RAISE EXCEPTION 'FAILED_BINDING_ADVANCED_CURSOR'; END IF;
 UPDATE public.social_channel_configs SET bot_token='456:synthetic-test-not-real-token' WHERE channel='bale';
 v:=public.spark_bale_poll_config_service('status');
 IF (v->>'enabled')::boolean IS DISTINCT FROM false OR EXISTS(SELECT 1 FROM spark_bale_poll.state WHERE next_offset IS NOT NULL OR lease_id IS NOT NULL) THEN RAISE EXCEPTION 'TOKEN_CHANGE_NOT_FENCED'; END IF;
END $test$;
ROLLBACK;
SELECT 'bale_polling_receiver_passed' AS result;
