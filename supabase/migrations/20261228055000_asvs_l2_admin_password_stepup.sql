-- Privileged password reset uses the same generation ledger as phone changes,
-- but never stores the password or its hash. Exact action + target are bound.
ALTER TABLE private.spark_admin_phone_change_proofs ADD COLUMN operation text NOT NULL DEFAULT 'phone_change';
ALTER TABLE private.spark_admin_phone_change_proofs ALTER COLUMN phone_hash DROP NOT NULL;
ALTER TABLE private.spark_admin_phone_change_proofs ADD CONSTRAINT spark_admin_sensitive_operation_v1
 CHECK((operation='phone_change' AND phone_hash IS NOT NULL) OR (operation='password_reset' AND phone_hash IS NULL));
-- Existing phone proof consume requires a non-null matching phone hash; its
-- existing unique generation index now excludes reuse across both actions.

CREATE OR REPLACE FUNCTION public.spark_begin_admin_password_reset_v1(p_target uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid:=auth.uid(); sid uuid; generation bigint; proof uuid; now_at timestamptz:=clock_timestamp();
BEGIN
 IF NOT COALESCE(private.is_current_session_fully_authorized(),false)
 OR NOT COALESCE(public.spark_session_is_live_v1(),false)
 OR NOT COALESCE(private.spark_admin_phone_change_allowed_v1(actor,p_target),false)
 THEN RETURN jsonb_build_object('ok',false,'error','PASSWORD_RESET_ACCESS'); END IF;
 BEGIN sid:=(auth.jwt()->>'session_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('ok',false,'error','PASSWORD_RESET_ACCESS'); END;
 SELECT s.spark_auth_generation INTO generation FROM auth.sessions s WHERE s.id=sid AND s.user_id=actor FOR UPDATE;
 IF generation IS NULL OR generation=9223372036854775807
 OR COALESCE(auth.jwt()->>'spark_auth_generation','0') IS DISTINCT FROM generation::text THEN
  RETURN jsonb_build_object('ok',false,'error','PASSWORD_RESET_ACCESS'); END IF;
 DELETE FROM private.spark_admin_phone_change_proofs WHERE actor_id=actor AND expires_at<=now_at;
 IF (SELECT count(*) FROM private.spark_admin_phone_change_proofs p WHERE p.session_id=sid AND p.expires_at>now_at)>=12 THEN
  RETURN jsonb_build_object('ok',false,'error','PASSWORD_RESET_RATE_LIMITED'); END IF;
 INSERT INTO private.spark_admin_phone_change_proofs(actor_id,session_id,target_id,phone_hash,base_generation,created_at,expires_at,operation)
 VALUES(actor,sid,p_target,NULL,generation,now_at,now_at+interval '5 minutes','password_reset')
 RETURNING id INTO proof;
 RETURN jsonb_build_object('ok',true,'proof_id',proof);
END $$;

CREATE OR REPLACE FUNCTION public.spark_consume_admin_password_reset_v1(p_target uuid,p_proof uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid:=auth.uid(); sid uuid; generation bigint; proof private.spark_admin_phone_change_proofs%ROWTYPE; now_at timestamptz:=clock_timestamp();
BEGIN
 IF NOT COALESCE(private.is_current_session_fully_authorized(),false)
 OR NOT COALESCE(public.spark_session_is_live_v1(),false)
 OR NOT COALESCE(private.spark_admin_phone_change_allowed_v1(actor,p_target),false)
 THEN RETURN jsonb_build_object('ok',false,'error','PASSWORD_RESET_ACCESS'); END IF;
 IF p_proof IS NULL THEN RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 BEGIN sid:=(auth.jwt()->>'session_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('ok',false,'error','PASSWORD_RESET_ACCESS'); END;
 SELECT s.spark_auth_generation INTO generation FROM auth.sessions s WHERE s.id=sid AND s.user_id=actor FOR UPDATE;
 IF generation IS NULL OR auth.jwt()->>'spark_auth_generation' IS DISTINCT FROM generation::text
 OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 SELECT * INTO proof FROM private.spark_admin_phone_change_proofs p WHERE p.id=p_proof AND p.actor_id=actor
  AND p.session_id=sid AND p.target_id=p_target AND p.operation='password_reset' AND p.phone_hash IS NULL
  AND p.consumed_at IS NULL AND p.expires_at>now_at FOR UPDATE;
 IF NOT FOUND OR generation IS DISTINCT FROM proof.base_generation+1 THEN
  RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 IF NOT EXISTS(SELECT 1 FROM auth.mfa_amr_claims m WHERE m.session_id=sid
      AND m.authentication_method='totp' AND m.updated_at>=proof.created_at AND m.updated_at<=now_at)
 OR EXISTS(SELECT 1 FROM private.spark_admin_phone_change_proofs p WHERE p.session_id=sid AND p.proved_generation=generation)
 THEN RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 IF NOT COALESCE(private.spark_admin_phone_change_allowed_v1(actor,p_target),false)
 THEN RETURN jsonb_build_object('ok',false,'error','PASSWORD_RESET_ACCESS'); END IF;
 UPDATE private.spark_admin_phone_change_proofs SET consumed_at=now_at,proved_generation=generation WHERE id=p_proof;
 RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.spark_begin_admin_password_reset_v1(uuid), public.spark_consume_admin_password_reset_v1(uuid,uuid)
 FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.spark_begin_admin_password_reset_v1(uuid), public.spark_consume_admin_password_reset_v1(uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
