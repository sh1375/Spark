-- ASVS 7.4.2: preserve administrative revoke_all_sessions contract and ACL,
-- and terminate native GoTrue sessions in the same transaction.
BEGIN;
DO $migration$
DECLARE
 v_oid oid := 'public.revoke_all_sessions(uuid)'::regprocedure;
 v_definition text;
 v_source text;
 v_expected text := $old$
 DECLARE v_count int;
 BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='all_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL;
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
 END;
 $old$;
 v_replacement text := $new$
 DECLARE
   v_count int;
   v_revoked uuid[];
 BEGIN
   IF p_user_id IS NULL THEN
     RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS');
   END IF;
   -- Update Spark state first. Then apply GoTrue's native logout semantics
   -- (delete the target user's sessions; linked refresh tokens cascade).
   WITH changed AS (
     UPDATE public.session_security_state
       SET revoked_at=now(), revoke_reason='all_sessions'
       WHERE user_id=p_user_id AND revoked_at IS NULL
       RETURNING session_id
   ) SELECT array_agg(session_id) INTO v_revoked FROM changed;
   WITH removed AS (
     DELETE FROM auth.sessions WHERE user_id=p_user_id RETURNING id
   )
   SELECT count(*) INTO v_count FROM (
     SELECT unnest(COALESCE(v_revoked,ARRAY[]::uuid[])) AS sid
     UNION SELECT id FROM removed
   ) unique_sessions;
   RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
 END;
 $new$;
BEGIN
 SELECT prosrc,pg_get_functiondef(oid) INTO v_source,v_definition FROM pg_proc WHERE oid=v_oid
   AND prosecdef AND prorettype='jsonb'::regtype;
 IF v_source IS NULL THEN
   RAISE EXCEPTION 'Unexpected revoke_all_sessions function signature/security mode';
 END IF;
 IF regexp_replace(lower(v_source),'[[:space:]]+','','g') IS DISTINCT FROM
    regexp_replace(lower(v_expected),'[[:space:]]+','','g') THEN
   RAISE EXCEPTION 'Unexpected revoke_all_sessions implementation; review explicitly';
 END IF;
 -- Upstream GoTrue v2.198.0 native logout relies on this validated FK.
 IF NOT EXISTS (
   SELECT 1 FROM pg_constraint c
   WHERE c.contype='f' AND c.conrelid='auth.refresh_tokens'::regclass
    AND c.confrelid='auth.sessions'::regclass AND c.confdeltype='c'
    AND c.convalidated
    AND c.conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='session_id')]::smallint[]
    AND c.confkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.confrelid AND attname='id')]::smallint[]
 ) THEN RAISE EXCEPTION 'Native refresh token cascade is not verified'; END IF;
 -- CREATE OR REPLACE from the live definition preserves the exact signature,
 -- OID, owner, ACL, SECURITY DEFINER and search_path/configuration.
 IF position(v_source IN v_definition)=0 THEN
   RAISE EXCEPTION 'Unable to identify exact function body';
 END IF;
 EXECUTE replace(v_definition,v_source,v_replacement);
END $migration$;
NOTIFY pgrst,'reload schema';
COMMIT;
