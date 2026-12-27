-- Bale optional outbound-poll receiver. Existing webhook proof and nonce
-- binding are unchanged. No token, message text, chat ID or nonce in state.
CREATE SCHEMA IF NOT EXISTS spark_bale_poll;
REVOKE ALL ON SCHEMA spark_bale_poll FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE IF NOT EXISTS spark_bale_poll.state (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,
 revision bigint NOT NULL DEFAULT 1,
 next_offset bigint CHECK(next_offset BETWEEN 0 AND 9007199254740991),
 lease_id uuid, lease_until timestamptz,
 last_attempt timestamptz, last_success timestamptz,
 last_status text NOT NULL DEFAULT 'disabled' CHECK(last_status IN ('disabled','pending','ready','provider_unavailable','blocked_webhook','gateway_active','invalid_response','processing_error')),
 CHECK((lease_id IS NULL)=(lease_until IS NULL))
);
INSERT INTO spark_bale_poll.state(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS spark_bale_poll.events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor uuid NOT NULL, enabled boolean NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE spark_bale_poll.state ENABLE ROW LEVEL SECURITY;
ALTER TABLE spark_bale_poll.events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA spark_bale_poll FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA spark_bale_poll FROM PUBLIC,anon,authenticated,service_role;

-- Changing the bot token or removing the config invalidates the previously
-- persisted cursor. Changing active/username stops polling but preserves the
-- cursor of the same bot. Never automatically enable a different bot.
CREATE OR REPLACE FUNCTION spark_bale_poll.on_channel_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE reset_cursor boolean:=false; stop_poll boolean:=false;
BEGIN
 IF TG_OP='DELETE' THEN
   IF OLD.channel='bale' THEN reset_cursor:=true;stop_poll:=true; END IF;
 ELSIF TG_OP='INSERT' THEN
   IF NEW.channel='bale' THEN reset_cursor:=true;stop_poll:=true; END IF;
 ELSE
   IF OLD.channel='bale' OR NEW.channel='bale' THEN
     reset_cursor:= OLD.channel IS DISTINCT FROM NEW.channel OR OLD.bot_token IS DISTINCT FROM NEW.bot_token;
     stop_poll:= reset_cursor OR OLD.is_active IS DISTINCT FROM NEW.is_active OR OLD.bot_username IS DISTINCT FROM NEW.bot_username;
   END IF;
 END IF;
 IF stop_poll THEN
   UPDATE spark_bale_poll.state SET enabled=false,revision=revision+1,lease_id=NULL,lease_until=NULL,
     next_offset=CASE WHEN reset_cursor THEN NULL ELSE next_offset END,
     last_status='disabled',last_attempt=NULL,last_success=NULL WHERE singleton;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION spark_bale_poll.on_channel_change() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS spark_bale_poll_channel_change ON public.social_channel_configs;
CREATE TRIGGER spark_bale_poll_channel_change AFTER INSERT OR UPDATE OR DELETE ON public.social_channel_configs
 FOR EACH ROW EXECUTE FUNCTION spark_bale_poll.on_channel_change();

CREATE OR REPLACE FUNCTION public.spark_bale_poll_config_service(p_action text,p_actor uuid DEFAULT NULL,p_revision bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s spark_bale_poll.state%ROWTYPE; token text; active boolean;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('status','enable','disable') THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
 -- Consistent lock order with the config-change trigger and claim/apply.
 SELECT bot_token,is_active INTO token,active FROM public.social_channel_configs WHERE channel='bale' FOR UPDATE;
 SELECT * INTO STRICT s FROM spark_bale_poll.state WHERE singleton FOR UPDATE;
 IF p_action<>'status' AND p_actor IS NULL THEN RAISE EXCEPTION 'invalid actor' USING ERRCODE='22023'; END IF;
 IF p_action='enable' THEN
   IF s.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'stale config' USING ERRCODE='PT409'; END IF;
   IF active IS DISTINCT FROM true OR coalesce(length(btrim(token)),0)<1 THEN RAISE EXCEPTION 'missing active bot' USING ERRCODE='22023'; END IF;
   IF NOT s.enabled THEN
     UPDATE spark_bale_poll.state SET enabled=true,revision=revision+1,last_status='pending',last_attempt=NULL,last_success=NULL
       WHERE singleton RETURNING * INTO s;
   END IF;
 ELSIF p_action='disable' AND s.enabled THEN
   UPDATE spark_bale_poll.state SET enabled=false,revision=revision+1,last_status='disabled',lease_id=NULL,lease_until=NULL,last_attempt=NULL,last_success=NULL
     WHERE singleton RETURNING * INTO s;
 END IF;
 IF p_action<>'status' THEN INSERT INTO spark_bale_poll.events(actor,enabled) VALUES(p_actor,s.enabled); END IF;
 RETURN jsonb_build_object('enabled',s.enabled,'revision',s.revision,'last_attempt',s.last_attempt,'last_success',s.last_success,
   'last_status',s.last_status,'busy',coalesce(s.lease_until>clock_timestamp(),false));
END $$;
REVOKE ALL ON FUNCTION public.spark_bale_poll_config_service(text,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_bale_poll_config_service(text,uuid,bigint) TO service_role;

-- Only the server worker can claim. Its lease and stored offset prevent
-- parallel consumers/acknowledging updates before successful local processing.
CREATE OR REPLACE FUNCTION public.spark_bale_poll_claim_service()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s spark_bale_poll.state%ROWTYPE; token text; active boolean; rid uuid;
BEGIN
 SELECT bot_token,is_active INTO token,active FROM public.social_channel_configs WHERE channel='bale' FOR UPDATE;
 SELECT * INTO STRICT s FROM spark_bale_poll.state WHERE singleton FOR UPDATE;
 IF NOT s.enabled OR active IS DISTINCT FROM true OR coalesce(length(btrim(token)),0)<1 THEN RETURN jsonb_build_object('state','disabled'); END IF;
 IF s.lease_until>clock_timestamp() OR s.last_attempt>clock_timestamp()-interval '30 seconds' THEN RETURN jsonb_build_object('state','busy'); END IF;
 rid:=gen_random_uuid();
 UPDATE spark_bale_poll.state SET lease_id=rid,lease_until=clock_timestamp()+interval '60 seconds',last_attempt=clock_timestamp() WHERE singleton;
 RETURN jsonb_build_object('state','claimed','lease_id',rid,'offset',s.next_offset,'token',token,'revision',s.revision);
END $$;
REVOKE ALL ON FUNCTION public.spark_bale_poll_claim_service() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_bale_poll_claim_service() TO service_role;

-- Each provider batch is processed in one transaction. Nonce consumption
-- and advancing the durable cursor commit together; a DB exception rolls back
-- both, so a later poll does not acknowledge the failed batch.
CREATE OR REPLACE FUNCTION public.spark_bale_poll_apply_service(p_lease uuid,p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s spark_bale_poll.state%ROWTYPE; active boolean; item jsonb; uid bigint; previous_id bigint:=-1;
 cursor_value bigint; nonce text; chat text; cmd text; result jsonb; replies jsonb:='[]'::jsonb;
BEGIN
 IF p_lease IS NULL OR p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)>10 THEN RAISE EXCEPTION 'invalid batch' USING ERRCODE='22023'; END IF;
 SELECT is_active INTO active FROM public.social_channel_configs WHERE channel='bale' FOR UPDATE;
 SELECT * INTO STRICT s FROM spark_bale_poll.state WHERE singleton FOR UPDATE;
 IF NOT s.enabled OR active IS DISTINCT FROM true OR s.lease_id IS DISTINCT FROM p_lease OR s.lease_until<=clock_timestamp() THEN
   RAISE EXCEPTION 'stale lease' USING ERRCODE='PT409';
 END IF;
 cursor_value:=s.next_offset;
 FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
   IF jsonb_typeof(item)<>'object' OR (item->>'update_id') IS NULL OR (item->>'update_id')!~'^[0-9]{1,16}$' THEN RAISE EXCEPTION 'invalid update id' USING ERRCODE='22023'; END IF;
   uid:=(item->>'update_id')::bigint;
   IF uid<=previous_id OR uid>=9007199254740991 THEN RAISE EXCEPTION 'unordered updates' USING ERRCODE='22023'; END IF;
   previous_id:=uid;
   IF cursor_value IS NOT NULL AND uid<cursor_value THEN CONTINUE; END IF;
   cmd:=item->>'command'; nonce:=item->>'nonce';chat:=item->>'chat_id';
   IF cmd IS NULL OR cmd NOT IN ('ignore','start','help','invalid','link') THEN RAISE EXCEPTION 'invalid command' USING ERRCODE='22023'; END IF;
   IF cmd<>'ignore' THEN
     IF chat IS NULL OR chat!~'^-?[1-9][0-9]{0,15}$' OR abs(chat::bigint)>9007199254740991 THEN RAISE EXCEPTION 'invalid chat id' USING ERRCODE='22023'; END IF;
     IF cmd='link' THEN
       IF nonce IS NULL OR nonce!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid nonce' USING ERRCODE='22023'; END IF;
       result:=public.consume_bale_link_nonce_service(nonce,chat);
       IF jsonb_typeof(result->'ok') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'nonce result unavailable'; END IF;
       cmd:=CASE WHEN (result->>'ok')::boolean THEN 'linked' ELSE 'invalid' END;
     END IF;
     replies:=replies||jsonb_build_array(jsonb_build_object('chat_id',chat,'reply',cmd));
   END IF;
   cursor_value:=uid+1;
 END LOOP;
 UPDATE spark_bale_poll.state SET next_offset=cursor_value,last_success=clock_timestamp(),last_status='ready' WHERE singleton;
 RETURN replies;
END $$;
REVOKE ALL ON FUNCTION public.spark_bale_poll_apply_service(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_bale_poll_apply_service(uuid,jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.spark_bale_poll_finish_service(p_lease uuid,p_status text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF p_status IS NULL OR p_status NOT IN ('ready','provider_unavailable','blocked_webhook','gateway_active','invalid_response','processing_error') THEN RAISE EXCEPTION 'invalid status' USING ERRCODE='22023'; END IF;
 UPDATE spark_bale_poll.state SET lease_id=NULL,lease_until=NULL,last_status=p_status WHERE singleton AND enabled AND lease_id=p_lease;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.spark_bale_poll_finish_service(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_bale_poll_finish_service(uuid,text) TO service_role;
NOTIFY pgrst,'reload schema';
