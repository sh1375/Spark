-- ASVS 7.4.1/7.4.2: extend existing targeted revocation functions to native Auth sessions.
-- Preserve original guards, audit, signatures, ACL and search_path.
BEGIN;
DO $migration$
DECLARE
 v_oid oid;
 v_src text;
 v_flat text;
 v_definition text;
 v_anchor text;
 v_count int;
 v_name text;
 v_delete text;
 v_changed text;
 v_expected text;
 v_old_other text := $old$
 DECLARE v_count int;
 BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='other_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL AND (p_keep_session_id IS NULL OR session_id <> p_keep_session_id);
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
 END;
 $old$;
 v_new_other text := $new$
 DECLARE v_count int; v_revoked uuid[];
 BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 WITH changed AS (
   UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='other_sessions'
   WHERE user_id=p_user_id AND revoked_at IS NULL AND (p_keep_session_id IS NULL OR session_id<>p_keep_session_id)
   RETURNING session_id
 ) SELECT array_agg(session_id) INTO v_revoked FROM changed;
 WITH removed AS (
   DELETE FROM auth.sessions WHERE user_id=p_user_id AND (p_keep_session_id IS NULL OR id<>p_keep_session_id)
   RETURNING id
 )
 SELECT count(*) INTO v_count FROM (
   SELECT unnest(COALESCE(v_revoked,ARRAY[]::uuid[])) AS sid
   UNION SELECT id FROM removed
 ) AS unique_sessions;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
 END;
 $new$;
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_constraint c
   WHERE c.contype='f' AND c.conrelid='auth.refresh_tokens'::regclass
    AND c.confrelid='auth.sessions'::regclass AND c.confdeltype='c' AND c.convalidated
    AND c.conkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid AND attname='session_id')]::smallint[]
    AND c.confkey=ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.confrelid AND attname='id')]::smallint[]
 ) THEN RAISE EXCEPTION 'Native refresh token cascade is not verified'; END IF;

 FOREACH v_name IN ARRAY ARRAY[
  'public.revoke_session_security_state(uuid,uuid,text)',
  'public.revoke_other_sessions(uuid,uuid)',
  'public.admin_revoke_user_session(uuid,uuid,uuid,text)'
 ] LOOP
  v_oid := v_name::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO v_src,v_definition FROM pg_proc WHERE oid=v_oid
   AND prosecdef AND prorettype='jsonb'::regtype AND proowner='postgres'::regrole;
  IF v_src IS NULL OR has_function_privilege('authenticated',v_oid,'EXECUTE')
    OR has_function_privilege('anon',v_oid,'EXECUTE') OR NOT has_function_privilege('service_role',v_oid,'EXECUTE')
  THEN RAISE EXCEPTION 'Unexpected signature, owner or ACL: %',v_name; END IF;
  v_flat:=regexp_replace(lower(v_src),'[[:space:]]+','','g');
  IF v_name LIKE 'public.revoke_other_sessions%' THEN
   IF v_flat IS DISTINCT FROM regexp_replace(lower(v_old_other),'[[:space:]]+','','g') THEN
     RAISE EXCEPTION 'Unexpected revoke_other_sessions implementation';
   END IF;
   v_changed:=v_new_other;
  ELSE
   -- Keep every statement of original targeted functions; only append native deletion
   -- immediately before their sole success return, after ownership/authorization/audit.
   IF v_name LIKE 'public.revoke_session_security_state%' THEN
    v_expected:=$old$DECLARE v_updated int; BEGIN IF p_session_id IS NULL OR p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF; UPDATE public.session_security_state SET revoked_at=now(), revoke_reason=COALESCE(p_reason,'user_revoke') WHERE session_id=p_session_id AND user_id=p_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated; IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','NOT_FOUND'); END IF; RETURN jsonb_build_object('ok',true); END;$old$;
    IF v_flat IS DISTINCT FROM regexp_replace(lower(v_expected),'[[:space:]]+','','g')
     THEN RAISE EXCEPTION 'Unexpected revoke_session_security_state implementation'; END IF;
    v_delete:='DELETE FROM auth.sessions WHERE id=p_session_id AND user_id=p_user_id;';
   ELSE
    -- Exact critical anchors from the deployed implementation, verified in order.
    IF position('p_admin_user_idisnull' IN v_flat)=0
     OR position('p_target_user_idisnull' IN v_flat)=0
     OR position('p_session_idisnull' IN v_flat)=0
     OR position('user_id=p_admin_user_id' IN v_flat)=0
     OR position('is_security_administrue' IN v_flat)=0
     OR position('is_activeistrue' IN v_flat)=0
     OR position('account_status=''active''' IN v_flat)=0
     OR position('updatepublic.session_security_state' IN v_flat)=0
     OR position('session_id=p_session_id' IN v_flat)=0
     OR position('user_id=p_target_user_id' IN v_flat)=0
     OR position('revoked_atisnull' IN v_flat)=0
     OR position('ifv_updatedisnullthen' IN v_flat)=0
     OR position('session_not_found_or_already_revoked' IN v_flat)=0
     OR position('insertintopublic.security_audit_events' IN v_flat)=0
     OR position('admin_session_revoke' IN v_flat)=0
     OR position('updatepublic.session_security_state' IN v_flat) <= position('is_security_administrue' IN v_flat)
     OR position('insertintopublic.security_audit_events' IN v_flat) <= position('ifv_updatedisnullthen' IN v_flat)
    THEN RAISE EXCEPTION 'Unexpected administrator revocation guard or audit'; END IF;
    v_delete:='DELETE FROM auth.sessions WHERE id=p_session_id AND user_id=p_target_user_id;';
   END IF;
   SELECT count(*) INTO v_count FROM regexp_matches(v_src,
    'RETURN[[:space:]]+jsonb_build_object\([[:space:]]*''ok''[[:space:]]*,[[:space:]]*true[[:space:]]*\)[[:space:]]*;', 'gi');
   IF v_count<>1 THEN RAISE EXCEPTION 'Expected exactly one success return: %',v_name; END IF;
   v_anchor:=substring(v_src FROM '(?i)RETURN[[:space:]]+jsonb_build_object\([[:space:]]*''ok''[[:space:]]*,[[:space:]]*true[[:space:]]*\)[[:space:]]*;');
   IF position(v_anchor IN v_src)=0 THEN RAISE EXCEPTION 'No success return: %',v_name; END IF;
   IF v_name LIKE 'public.admin_revoke_user_session%' AND
     position('returnjsonb_build_object(''ok'',true);' IN v_flat)<=position('insertintopublic.security_audit_events' IN v_flat)
    THEN RAISE EXCEPTION 'Success return precedes administrator audit'; END IF;
   v_changed:=replace(v_src,v_anchor,v_delete||E'\n  '||v_anchor);
  END IF;
  IF position(v_src IN v_definition)=0 THEN RAISE EXCEPTION 'Unable to identify exact function body: %',v_name; END IF;
  EXECUTE replace(v_definition,v_src,v_changed);
 END LOOP;
END $migration$;
NOTIFY pgrst,'reload schema';
COMMIT;
