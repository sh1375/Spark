-- Run only against a synthetic Spark test database. No provider calls; rolled back.
BEGIN;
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
 UPDATE public.social_channel_configs SET bot_token='456:synthetic-test-not-real-token' WHERE channel='bale';
 v:=public.spark_bale_poll_config_service('status');
 IF (v->>'enabled')::boolean IS DISTINCT FROM false OR EXISTS(SELECT 1 FROM spark_bale_poll.state WHERE next_offset IS NOT NULL OR lease_id IS NOT NULL) THEN RAISE EXCEPTION 'TOKEN_CHANGE_NOT_FENCED'; END IF;
END $test$;
ROLLBACK;
SELECT 'bale_polling_receiver_passed' AS result;
