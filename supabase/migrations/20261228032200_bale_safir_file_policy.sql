-- Bind every uploaded Safir file to the verified kind and size so later policy changes are enforced.
ALTER TABLE spark_safir.requests ADD COLUMN IF NOT EXISTS file_kind text CHECK (file_kind IN ('images','documents','archives'));
ALTER TABLE spark_safir.requests ADD COLUMN IF NOT EXISTS file_bytes bigint CHECK (file_bytes BETWEEN 1 AND 5242880);
CREATE OR REPLACE FUNCTION public.spark_safir_claim_service(p_actor uuid,p_kind text,p_revision bigint,p_ids jsonb,p_file_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s spark_safir.settings%ROWTYPE; item jsonb; existing spark_safir.requests%ROWTYPE;
  fresh integer:=0; last_minute bigint; last_day bigint; response jsonb:='[]'::jsonb; rid uuid; fp text; created boolean; fk text; fb bigint;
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
    IF p_kind='upload' AND (coalesce(item->>'file_kind','') NOT IN ('images','documents','archives') OR coalesce(item->>'file_bytes','') !~ '^[1-9][0-9]{0,6}$' OR (item->>'file_bytes')::bigint > 5242880) THEN
      RAISE EXCEPTION 'invalid attachment metadata' USING ERRCODE='22023';
    END IF;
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
    fk:=CASE WHEN p_kind='upload' THEN item->>'file_kind' ELSE NULL END;
    fb:=CASE WHEN p_kind='upload' THEN (item->>'file_bytes')::bigint ELSE NULL END;
    INSERT INTO spark_safir.requests(id,actor,revision,kind,fingerprint,file_kind,file_bytes) VALUES(rid,p_actor,p_revision,p_kind,fp,fk,fb) ON CONFLICT DO NOTHING RETURNING * INTO existing;
    created:=FOUND;
    IF NOT created THEN SELECT * INTO STRICT existing FROM spark_safir.requests WHERE id=rid; END IF;
    response:=response||jsonb_build_array(jsonb_build_object('id',rid,'claimed',created,'state',existing.state,'provider_id',existing.provider_id,'provider_code',existing.provider_code));
  END LOOP;
  RETURN response;
END $$;
REVOKE ALL ON FUNCTION public.spark_safir_claim_service(uuid,text,bigint,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_safir_claim_service(uuid,text,bigint,jsonb,text) TO service_role;

CREATE OR REPLACE FUNCTION public.spark_safir_file_metadata_service(p_actor uuid,p_revision bigint,p_file_id text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' STABLE AS $$
 SELECT jsonb_build_object('kind',file_kind,'bytes',file_bytes)
 FROM spark_safir.requests
 WHERE actor=p_actor AND revision=p_revision AND provider_id=p_file_id AND kind='upload' AND state='uploaded'
   AND file_kind IS NOT NULL AND file_bytes IS NOT NULL
 ORDER BY created_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.spark_safir_file_metadata_service(uuid,bigint,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.spark_safir_file_metadata_service(uuid,bigint,text) TO service_role;
NOTIFY pgrst,'reload schema';
