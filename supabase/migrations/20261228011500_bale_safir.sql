-- Safir is an independent outbound integration. No app-readable secret or
-- historical message content is stored. Vault is already a Spark prerequisite.
CREATE SCHEMA IF NOT EXISTS spark_safir;
REVOKE ALL ON SCHEMA spark_safir FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE IF NOT EXISTS spark_safir.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  bot_id bigint CHECK (bot_id > 0 AND bot_id <= 9007199254740991),
  secret_id uuid,
  enabled boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR (bot_id IS NOT NULL AND secret_id IS NOT NULL))
);
INSERT INTO spark_safir.settings(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS spark_safir.requests (
  id uuid PRIMARY KEY,
  actor uuid NOT NULL,
  revision bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('send','upload')),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','sent','uploaded','rejected','uncertain')),
  provider_id text CHECK (provider_id IS NULL OR (length(provider_id) BETWEEN 1 AND 512 AND provider_id ~ '^[A-Za-z0-9_.:-]+),
  provider_code integer CHECK (provider_code IS NULL OR provider_code IN (2,3,4,8,17,20,21)),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS safir_requests_budget ON spark_safir.requests(kind,created_at);
CREATE INDEX IF NOT EXISTS safir_requests_file ON spark_safir.requests(actor,revision,provider_id) WHERE kind='upload' AND state='uploaded';
CREATE TABLE IF NOT EXISTS spark_safir.config_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor uuid NOT NULL,
  action text NOT NULL CHECK(action IN ('save','enable','disable')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE spark_safir.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE spark_safir.requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE spark_safir.config_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA spark_safir FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA spark_safir FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.spark_safir_config_service(p_action text, p_actor uuid, p_bot_id bigint DEFAULT NULL, p_api_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s spark_safir.settings%ROWTYPE; k text; secret uuid;
BEGIN
  IF p_actor IS NULL OR p_action IS NULL OR p_action NOT IN ('status','read','save','enable','disable') THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT s FROM spark_safir.settings WHERE singleton FOR UPDATE;
  IF p_action='save' THEN
    IF p_bot_id IS NULL OR p_bot_id<1 OR p_bot_id>9007199254740991 OR
       (p_api_key IS NULL AND s.secret_id IS NULL) OR
       (p_api_key IS NOT NULL AND (length(p_api_key)<8 OR length(p_api_key)>4096 OR p_api_key ~ '[[:cntrl:][:space:]]')) THEN
      RAISE EXCEPTION 'invalid' USING ERRCODE='22023';
    END IF;
    secret:=s.secret_id;
    IF p_api_key IS NOT NULL THEN
      IF secret IS NULL THEN
        secret:=vault.create_secret(p_api_key,'spark_bale_safir_api_key','Safir API access key');
      ELSE
        PERFORM vault.update_secret(secret,p_api_key);
      END IF;
    END IF;
    UPDATE spark_safir.settings SET bot_id=p_bot_id,secret_id=secret,enabled=false,revision=revision+1,updated_at=now() WHERE singleton RETURNING * INTO s;
  ELSIF p_action='enable' THEN
    IF s.secret_id IS NULL OR s.bot_id IS NULL OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE id=s.secret_id AND decrypted_secret IS NOT NULL) THEN
      RAISE EXCEPTION 'not configured' USING ERRCODE='22023';
    END IF;
    IF NOT s.enabled THEN UPDATE spark_safir.settings SET enabled=true,revision=revision+1,updated_at=now() WHERE singleton RETURNING * INTO s; END IF;
  ELSIF p_action='disable' AND s.enabled THEN
    UPDATE spark_safir.settings SET enabled=false,revision=revision+1,updated_at=now() WHERE singleton RETURNING * INTO s;
  END IF;
  IF p_action IN ('save','enable','disable') THEN INSERT INTO spark_safir.config_events(actor,action) VALUES(p_actor,p_action); END IF;
  IF p_action='read' AND s.enabled THEN SELECT decrypted_secret INTO k FROM vault.decrypted_secrets WHERE id=s.secret_id; END IF;
  RETURN jsonb_build_object('enabled',s.enabled,'bot_id',s.bot_id,'configured',s.secret_id IS NOT NULL,'revision',s.revision,'updated_at',s.updated_at)
    ||CASE WHEN p_action='read' THEN jsonb_build_object('api_key',k) ELSE '{}'::jsonb END;
END $$;
REVOKE ALL ON FUNCTION public.spark_safir_config_service(text,uuid,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_safir_config_service(text,uuid,bigint,text) TO service_role;

-- Reserve all new recipients before any network call. The singleton lock
-- serializes the global budget and claim, and the UUID cannot be reassigned.
CREATE OR REPLACE FUNCTION public.spark_safir_claim_service(p_actor uuid,p_kind text,p_revision bigint,p_ids jsonb,p_file_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s spark_safir.settings%ROWTYPE; item jsonb; existing spark_safir.requests%ROWTYPE;
  fresh integer:=0; last_minute bigint; last_day bigint; response jsonb:='[]'::jsonb; rid uuid; fp text; created boolean;
BEGIN
  IF p_actor IS NULL OR p_kind IS NULL OR p_ids IS NULL OR p_kind NOT IN ('send','upload') OR jsonb_typeof(p_ids)<>'array' OR jsonb_array_length(p_ids) NOT BETWEEN 1 AND (CASE WHEN p_kind='send' THEN 20 ELSE 1 END) THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE='22023';
  END IF;
  IF (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(p_ids))<>jsonb_array_length(p_ids) THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT s FROM spark_safir.settings WHERE singleton FOR UPDATE;
  IF NOT s.enabled OR s.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'disabled or stale' USING ERRCODE='PT409'; END IF;
  IF p_file_id IS NOT NULL AND (p_kind<>'send' OR NOT EXISTS (
      SELECT 1 FROM spark_safir.requests WHERE actor=p_actor AND revision=p_revision AND provider_id=p_file_id AND kind='upload' AND state='uploaded'
  )) THEN RAISE EXCEPTION 'invalid file' USING ERRCODE='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_ids) LOOP
    rid:=(item->>'id')::uuid; fp:=item->>'fingerprint';
    IF rid IS NULL OR fp IS NULL OR fp!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
    SELECT * INTO existing FROM spark_safir.requests WHERE id=rid;
    IF FOUND THEN
      IF existing.actor<>p_actor OR existing.revision<>p_revision OR existing.kind<>p_kind OR existing.fingerprint<>fp THEN RAISE EXCEPTION 'request conflict' USING ERRCODE='PT409'; END IF;
    ELSE fresh:=fresh+1; END IF;
  END LOOP;
  SELECT count(*) FILTER(WHERE created_at>now()-interval '1 minute'),count(*) INTO last_minute,last_day FROM spark_safir.requests WHERE kind=p_kind AND created_at>now()-interval '1 day';
  IF fresh>0 AND (last_minute+fresh>(CASE WHEN p_kind='send' THEN 20 ELSE 3 END) OR last_day+fresh>(CASE WHEN p_kind='send' THEN 500 ELSE 20 END)) THEN
    RAISE EXCEPTION 'rate limit' USING ERRCODE='PT429';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_ids) LOOP
    rid:=(item->>'id')::uuid;fp:=item->>'fingerprint';
    INSERT INTO spark_safir.requests(id,actor,revision,kind,fingerprint) VALUES(rid,p_actor,p_revision,p_kind,fp) ON CONFLICT DO NOTHING RETURNING * INTO existing;
    created:=FOUND;
    IF NOT created THEN SELECT * INTO STRICT existing FROM spark_safir.requests WHERE id=rid; END IF;
    response:=response||jsonb_build_array(jsonb_build_object('id',rid,'claimed',created,'state',existing.state,'provider_id',existing.provider_id,'provider_code',existing.provider_code));
  END LOOP;
  RETURN response;
END $$;
REVOKE ALL ON FUNCTION public.spark_safir_claim_service(uuid,text,bigint,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_safir_claim_service(uuid,text,bigint,jsonb,text) TO service_role;

CREATE OR REPLACE FUNCTION public.spark_safir_complete_service(p_actor uuid,p_id uuid,p_state text,p_provider_id text DEFAULT NULL,p_provider_code integer DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('sent','uploaded','rejected','uncertain') OR
    ((p_state IN ('sent','uploaded'))<>(p_provider_id IS NOT NULL)) THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
  UPDATE spark_safir.requests SET state=p_state,provider_id=p_provider_id,provider_code=p_provider_code,completed_at=now()
    WHERE id=p_id AND actor=p_actor AND state='reserved' AND
      ((kind='send' AND p_state<>'uploaded') OR (kind='upload' AND p_state<>'sent'));
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.spark_safir_complete_service(uuid,uuid,text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_safir_complete_service(uuid,uuid,text,text,integer) TO service_role;
NOTIFY pgrst,'reload schema';
)),
  provider_code integer CHECK (provider_code IS NULL OR provider_code IN (2,3,4,8,17,20,21)),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS safir_requests_budget ON spark_safir.requests(kind,created_at);
CREATE INDEX IF NOT EXISTS safir_requests_file ON spark_safir.requests(actor,revision,provider_id) WHERE kind='upload' AND state='uploaded';
CREATE TABLE IF NOT EXISTS spark_safir.config_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor uuid NOT NULL,
  action text NOT NULL CHECK(action IN ('save','enable','disable')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE spark_safir.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE spark_safir.requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE spark_safir.config_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA spark_safir FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA spark_safir FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.spark_safir_config_service(p_action text, p_actor uuid, p_bot_id bigint DEFAULT NULL, p_api_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s spark_safir.settings%ROWTYPE; k text; secret uuid;
BEGIN
  IF p_actor IS NULL OR p_action IS NULL OR p_action NOT IN ('status','read','save','enable','disable') THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT s FROM spark_safir.settings WHERE singleton FOR UPDATE;
  IF p_action='save' THEN
    IF p_bot_id IS NULL OR p_bot_id<1 OR p_bot_id>9007199254740991 OR
       (p_api_key IS NULL AND s.secret_id IS NULL) OR
       (p_api_key IS NOT NULL AND (length(p_api_key)<8 OR length(p_api_key)>4096 OR p_api_key ~ '[[:cntrl:][:space:]]')) THEN
      RAISE EXCEPTION 'invalid' USING ERRCODE='22023';
    END IF;
    secret:=s.secret_id;
    IF p_api_key IS NOT NULL THEN
      IF secret IS NULL THEN
        secret:=vault.create_secret(p_api_key,'spark_bale_safir_api_key','Safir API access key');
      ELSE
        PERFORM vault.update_secret(secret,p_api_key);
      END IF;
    END IF;
    UPDATE spark_safir.settings SET bot_id=p_bot_id,secret_id=secret,enabled=false,revision=revision+1,updated_at=now() WHERE singleton RETURNING * INTO s;
  ELSIF p_action='enable' THEN
    IF s.secret_id IS NULL OR s.bot_id IS NULL OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE id=s.secret_id AND decrypted_secret IS NOT NULL) THEN
      RAISE EXCEPTION 'not configured' USING ERRCODE='22023';
    END IF;
    IF NOT s.enabled THEN UPDATE spark_safir.settings SET enabled=true,revision=revision+1,updated_at=now() WHERE singleton RETURNING * INTO s; END IF;
  ELSIF p_action='disable' AND s.enabled THEN
    UPDATE spark_safir.settings SET enabled=false,revision=revision+1,updated_at=now() WHERE singleton RETURNING * INTO s;
  END IF;
  IF p_action IN ('save','enable','disable') THEN INSERT INTO spark_safir.config_events(actor,action) VALUES(p_actor,p_action); END IF;
  IF p_action='read' AND s.enabled THEN SELECT decrypted_secret INTO k FROM vault.decrypted_secrets WHERE id=s.secret_id; END IF;
  RETURN jsonb_build_object('enabled',s.enabled,'bot_id',s.bot_id,'configured',s.secret_id IS NOT NULL,'revision',s.revision,'updated_at',s.updated_at)
    ||CASE WHEN p_action='read' THEN jsonb_build_object('api_key',k) ELSE '{}'::jsonb END;
END $$;
REVOKE ALL ON FUNCTION public.spark_safir_config_service(text,uuid,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_safir_config_service(text,uuid,bigint,text) TO service_role;

-- Reserve all new recipients before any network call. The singleton lock
-- serializes the global budget and claim, and the UUID cannot be reassigned.
CREATE OR REPLACE FUNCTION public.spark_safir_claim_service(p_actor uuid,p_kind text,p_revision bigint,p_ids jsonb,p_file_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s spark_safir.settings%ROWTYPE; item jsonb; existing spark_safir.requests%ROWTYPE;
  fresh integer:=0; last_minute bigint; last_day bigint; response jsonb:='[]'::jsonb; rid uuid; fp text; created boolean;
BEGIN
  IF p_actor IS NULL OR p_kind IS NULL OR p_ids IS NULL OR p_kind NOT IN ('send','upload') OR jsonb_typeof(p_ids)<>'array' OR jsonb_array_length(p_ids) NOT BETWEEN 1 AND (CASE WHEN p_kind='send' THEN 20 ELSE 1 END) THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE='22023';
  END IF;
  IF (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(p_ids))<>jsonb_array_length(p_ids) THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT s FROM spark_safir.settings WHERE singleton FOR UPDATE;
  IF NOT s.enabled OR s.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'disabled or stale' USING ERRCODE='PT409'; END IF;
  IF p_file_id IS NOT NULL AND (p_kind<>'send' OR NOT EXISTS (
      SELECT 1 FROM spark_safir.requests WHERE actor=p_actor AND revision=p_revision AND provider_id=p_file_id AND kind='upload' AND state='uploaded'
  )) THEN RAISE EXCEPTION 'invalid file' USING ERRCODE='22023'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_ids) LOOP
    rid:=(item->>'id')::uuid; fp:=item->>'fingerprint';
    IF rid IS NULL OR fp IS NULL OR fp!~'^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
    SELECT * INTO existing FROM spark_safir.requests WHERE id=rid;
    IF FOUND THEN
      IF existing.actor<>p_actor OR existing.revision<>p_revision OR existing.kind<>p_kind OR existing.fingerprint<>fp THEN RAISE EXCEPTION 'request conflict' USING ERRCODE='PT409'; END IF;
    ELSE fresh:=fresh+1; END IF;
  END LOOP;
  SELECT count(*) FILTER(WHERE created_at>now()-interval '1 minute'),count(*) INTO last_minute,last_day FROM spark_safir.requests WHERE kind=p_kind AND created_at>now()-interval '1 day';
  IF fresh>0 AND (last_minute+fresh>(CASE WHEN p_kind='send' THEN 20 ELSE 3 END) OR last_day+fresh>(CASE WHEN p_kind='send' THEN 500 ELSE 20 END)) THEN
    RAISE EXCEPTION 'rate limit' USING ERRCODE='PT429';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_ids) LOOP
    rid:=(item->>'id')::uuid;fp:=item->>'fingerprint';
    INSERT INTO spark_safir.requests(id,actor,revision,kind,fingerprint) VALUES(rid,p_actor,p_revision,p_kind,fp) ON CONFLICT DO NOTHING RETURNING * INTO existing;
    created:=FOUND;
    IF NOT created THEN SELECT * INTO STRICT existing FROM spark_safir.requests WHERE id=rid; END IF;
    response:=response||jsonb_build_array(jsonb_build_object('id',rid,'claimed',created,'state',existing.state,'provider_id',existing.provider_id,'provider_code',existing.provider_code));
  END LOOP;
  RETURN response;
END $$;
REVOKE ALL ON FUNCTION public.spark_safir_claim_service(uuid,text,bigint,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_safir_claim_service(uuid,text,bigint,jsonb,text) TO service_role;

CREATE OR REPLACE FUNCTION public.spark_safir_complete_service(p_actor uuid,p_id uuid,p_state text,p_provider_id text DEFAULT NULL,p_provider_code integer DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_state IS NULL OR p_state NOT IN ('sent','uploaded','rejected','uncertain') OR
    ((p_state IN ('sent','uploaded'))<>(p_provider_id IS NOT NULL)) THEN RAISE EXCEPTION 'invalid' USING ERRCODE='22023'; END IF;
  UPDATE spark_safir.requests SET state=p_state,provider_id=p_provider_id,provider_code=p_provider_code,completed_at=now()
    WHERE id=p_id AND actor=p_actor AND state='reserved' AND
      ((kind='send' AND p_state<>'uploaded') OR (kind='upload' AND p_state<>'sent'));
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.spark_safir_complete_service(uuid,uuid,text,text,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_safir_complete_service(uuid,uuid,text,text,integer) TO service_role;
NOTIFY pgrst,'reload schema';
