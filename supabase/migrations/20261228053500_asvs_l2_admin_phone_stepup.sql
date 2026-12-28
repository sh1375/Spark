-- Privileged phone-change approval uses a dedicated one-time challenge.
-- The native Auth issuer must rotate session generation on verified TOTP.
-- Neither an existing FULL session nor a general account-security grant is sufficient.
DO $$ BEGIN
 IF to_regprocedure('private.is_current_session_fully_authorized()') IS NULL
 OR to_regprocedure('public.spark_session_is_live_v1()') IS NULL
 OR NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='auth.sessions'::regclass
    AND attname='spark_auth_generation' AND atttypid='bigint'::regtype AND attnotnull AND NOT attisdropped)
 OR position('spark_auth_generation' in pg_get_functiondef('public.spark_session_is_live_v1()'::regprocedure))=0
 OR to_regclass('auth.mfa_amr_claims') IS NULL
 THEN RAISE EXCEPTION 'Native session generation and canonical access prerequisites required'; END IF;
END $$;
CREATE TABLE IF NOT EXISTS private.spark_admin_phone_change_proofs (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 actor_id uuid NOT NULL,
 session_id uuid NOT NULL REFERENCES auth.sessions(id) ON DELETE CASCADE,
 target_id uuid NOT NULL,
 phone_hash bytea NOT NULL,
 base_generation bigint NOT NULL CHECK(base_generation>=0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL,
 proved_generation bigint,
 consumed_at timestamptz,
 CHECK((proved_generation IS NULL)=(consumed_at IS NULL))
);
REVOKE ALL ON TABLE private.spark_admin_phone_change_proofs FROM PUBLIC, anon, authenticated, service_role;
CREATE UNIQUE INDEX IF NOT EXISTS spark_admin_phone_change_proof_generation
 ON private.spark_admin_phone_change_proofs(session_id,proved_generation) WHERE proved_generation IS NOT NULL;

CREATE OR REPLACE FUNCTION private.spark_admin_phone_change_allowed_v1(p_actor uuid,p_target uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
 SELECT p_actor IS NOT NULL AND p_target IS NOT NULL AND p_actor<>p_target
 AND EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=p_actor
    AND p.is_security_admin IS TRUE AND p.is_active IS TRUE AND p.account_status::text='ACTIVE')
 -- Security administrators cannot substitute their own or other privileged accounts'
 -- recovery number through the general user editor.
 AND EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=p_target
    AND p.is_admin IS FALSE AND p.is_security_admin IS FALSE
    AND p.is_active IS TRUE AND p.account_status::text='ACTIVE');
$$;
REVOKE ALL ON FUNCTION private.spark_admin_phone_change_allowed_v1(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.spark_begin_admin_phone_change_v1(p_target uuid,p_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid:=auth.uid(); sid uuid; generation bigint; proof uuid; now_at timestamptz:=clock_timestamp();
BEGIN
 IF NOT COALESCE(private.is_current_session_fully_authorized(),false)
 OR NOT COALESCE(public.spark_session_is_live_v1(),false)
 OR NOT COALESCE(private.spark_admin_phone_change_allowed_v1(actor,p_target),false)
 THEN RETURN jsonb_build_object('ok',false,'error','PHONE_CHANGE_ACCESS'); END IF;
 IF p_phone IS NULL OR p_phone !~ '^989[0-9]{9}$' THEN
  RETURN jsonb_build_object('ok',false,'error','INVALID_PHONE'); END IF;
 BEGIN sid:=(auth.jwt()->>'session_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('ok',false,'error','PHONE_CHANGE_ACCESS'); END;
 SELECT s.spark_auth_generation INTO generation FROM auth.sessions s WHERE s.id=sid AND s.user_id=actor FOR UPDATE;
 IF generation IS NULL OR generation=9223372036854775807
 OR COALESCE(auth.jwt()->>'spark_auth_generation','0') IS DISTINCT FROM generation::text THEN
  RETURN jsonb_build_object('ok',false,'error','PHONE_CHANGE_ACCESS'); END IF;
 -- Bound outstanding challenges and serialize concurrent starts on the session.
 DELETE FROM private.spark_admin_phone_change_proofs WHERE actor_id=actor AND expires_at<=now_at;
 IF (SELECT count(*) FROM private.spark_admin_phone_change_proofs p WHERE p.session_id=sid AND p.expires_at>now_at)>=12 THEN
  RETURN jsonb_build_object('ok',false,'error','PHONE_CHANGE_RATE_LIMITED'); END IF;
 INSERT INTO private.spark_admin_phone_change_proofs(actor_id,session_id,target_id,phone_hash,base_generation,created_at,expires_at)
 VALUES(actor,sid,p_target,pg_catalog.sha256(pg_catalog.convert_to(p_phone,'UTF8')),generation,now_at,now_at+interval '5 minutes')
 RETURNING id INTO proof;
 RETURN jsonb_build_object('ok',true,'proof_id',proof);
END $$;

CREATE OR REPLACE FUNCTION public.spark_consume_admin_phone_change_v1(p_target uuid,p_phone text,p_proof uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE actor uuid:=auth.uid(); sid uuid; generation bigint; proof private.spark_admin_phone_change_proofs%ROWTYPE; now_at timestamptz:=clock_timestamp();
BEGIN
 IF NOT COALESCE(private.is_current_session_fully_authorized(),false)
 OR NOT COALESCE(public.spark_session_is_live_v1(),false)
 OR NOT COALESCE(private.spark_admin_phone_change_allowed_v1(actor,p_target),false)
 THEN RETURN jsonb_build_object('ok',false,'error','PHONE_CHANGE_ACCESS'); END IF;
 IF p_phone IS NULL OR p_phone !~ '^989[0-9]{9}$' OR p_proof IS NULL THEN
  RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 BEGIN sid:=(auth.jwt()->>'session_id')::uuid; EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_object('ok',false,'error','PHONE_CHANGE_ACCESS'); END;
 -- Use the trusted server session, not a client-provided generation or timestamp.
 SELECT s.spark_auth_generation INTO generation FROM auth.sessions s WHERE s.id=sid AND s.user_id=actor FOR UPDATE;
 IF generation IS NULL OR auth.jwt()->>'spark_auth_generation' IS DISTINCT FROM generation::text
 OR auth.jwt()->>'aal' IS DISTINCT FROM 'aal2' THEN
  RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 SELECT * INTO proof FROM private.spark_admin_phone_change_proofs p WHERE p.id=p_proof AND p.actor_id=actor
  AND p.session_id=sid AND p.target_id=p_target AND p.phone_hash=pg_catalog.sha256(pg_catalog.convert_to(p_phone,'UTF8'))
  AND p.consumed_at IS NULL AND p.expires_at>now_at FOR UPDATE;
 IF NOT FOUND OR generation IS DISTINCT FROM proof.base_generation+1 THEN
  RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 -- GoTrue v2.200.0 mfa_amr_claims.UpdatedAt tracks the actual verified method.
 -- A separate post-challenge TOTP verification is required; ordinary token refresh does not rotate generation.
 IF NOT EXISTS(SELECT 1 FROM auth.mfa_amr_claims m WHERE m.session_id=sid
      AND m.authentication_method='totp' AND m.updated_at>=proof.created_at AND m.updated_at<=now_at)
 OR EXISTS(SELECT 1 FROM private.spark_admin_phone_change_proofs p WHERE p.session_id=sid AND p.proved_generation=generation)
 THEN RETURN jsonb_build_object('ok',false,'error','STEP_UP_REQUIRED'); END IF;
 IF NOT COALESCE(private.spark_admin_phone_change_allowed_v1(actor,p_target),false)
 THEN RETURN jsonb_build_object('ok',false,'error','PHONE_CHANGE_ACCESS'); END IF;
 UPDATE private.spark_admin_phone_change_proofs SET consumed_at=now_at,proved_generation=generation WHERE id=p_proof;
 RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.spark_begin_admin_phone_change_v1(uuid,text), public.spark_consume_admin_phone_change_v1(uuid,text,uuid)
 FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.spark_begin_admin_phone_change_v1(uuid,text), public.spark_consume_admin_phone_change_v1(uuid,text,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
