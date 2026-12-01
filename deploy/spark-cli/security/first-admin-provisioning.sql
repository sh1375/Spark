-- Deployment-only operation. No public RPC and no SECURITY DEFINER function.
-- Run through the trusted local Manager console after explicit operator approval.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog, pg_temp;

CREATE TEMP TABLE spark_bootstrap_input ON COMMIT DROP AS
SELECT :'target_user_id'::uuid AS user_id,
       :'target_username'::text AS username,
       btrim(:'change_reason'::text) AS reason;

DO $bootstrap$
DECLARE
  input record;
  candidate public.profiles%ROWTYPE;
  request_id uuid := gen_random_uuid();
  new_version bigint;
  before_state jsonb;
  after_state jsonb;
BEGIN
  IF session_user <> 'postgres' OR current_user <> 'postgres' OR auth.uid() IS NOT NULL THEN
    RAISE EXCEPTION 'DEPLOYMENT_OPERATOR_REQUIRED';
  END IF;

  SELECT * INTO STRICT input FROM pg_temp.spark_bootstrap_input;
  IF input.user_id IS NULL OR length(input.username) NOT BETWEEN 1 AND 128
     OR length(input.reason) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION 'INVALID_BOOTSTRAP_INPUT';
  END IF;

  -- Serialize against normal role/profile writers. Never disable a trigger.
  LOCK TABLE public.profiles IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.security_admin_role_history IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.security_audit_events IN SHARE ROW EXCLUSIVE MODE;

  IF to_regclass('private.spark_initial_admin_install') IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.profiles WHERE is_admin IS TRUE OR is_security_admin IS TRUE)
     OR EXISTS (SELECT 1 FROM public.security_admin_role_history)
     OR EXISTS (
       SELECT 1 FROM public.security_audit_events
       WHERE result = 'success' AND event_type IN ('user_role_changed','security_admin_role_changed')
     ) THEN
    RAISE EXCEPTION 'NOT_FIRST_INSTALL';
  END IF;

  SELECT * INTO STRICT candidate FROM public.profiles
    WHERE user_id = input.user_id AND username = input.username FOR UPDATE;
  IF candidate.is_active IS DISTINCT FROM true OR candidate.account_status <> 'ACTIVE'
     OR candidate.is_admin IS DISTINCT FROM false
     OR candidate.is_security_admin IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'TARGET_NOT_ELIGIBLE';
  END IF;

  PERFORM 1 FROM auth.mfa_factors
    WHERE user_id = input.user_id AND factor_type = 'totp' AND status = 'verified'
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'TARGET_TOTP_REQUIRED'; END IF;

  -- A permanent, private deployment marker is created atomically, not reset
  -- when the original administrator leaves. Existing markers always deny.
  CREATE TABLE private.spark_initial_admin_install (
    singleton boolean PRIMARY KEY CHECK (singleton),
    target_user_id uuid NOT NULL,
    request_id uuid NOT NULL,
    installed_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  ALTER TABLE private.spark_initial_admin_install ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE private.spark_initial_admin_install FROM PUBLIC, anon, authenticated, service_role;

  new_version := candidate.security_role_version + 1;
  before_state := jsonb_build_object('role','user','is_admin',false,'is_security_admin',false,
                                    'security_role_version',candidate.security_role_version);
  after_state := jsonb_build_object('role','security_admin','is_admin',true,'is_security_admin',true,
                                   'security_role_version',new_version);

  -- Use the trusted database deployment identity. Do not impersonate a browser
  -- user, fabricate an MFA grant, or change any existing authorization guard.
  UPDATE public.profiles
     SET is_admin = true, is_security_admin = true, security_role_version = new_version
   WHERE user_id = input.user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'TARGET_UPDATE_FAILED'; END IF;

  INSERT INTO public.security_admin_role_history
    (target_user_id,actor_user_id,old_value,new_value,old_version,new_version,session_id,request_id,change_reason)
  VALUES (input.user_id,NULL,false,true,candidate.security_role_version,new_version,NULL,request_id,input.reason);

  INSERT INTO public.security_audit_events
    (actor_user_id,target_user_id,event_type,event_category,severity,session_id,request_id,result,before_state,after_state,metadata)
  VALUES (NULL,input.user_id,'user_role_changed','access','warning',NULL,request_id,'success',
    public.sanitize_audit_metadata(before_state),public.sanitize_audit_metadata(after_state),
    public.sanitize_audit_metadata(jsonb_build_object('change_reason',input.reason,
      'source','local_deployment_bootstrap','database_operator',session_user)));

  INSERT INTO private.spark_initial_admin_install(singleton,target_user_id,request_id)
    VALUES (true,input.user_id,request_id);
END;
$bootstrap$;
COMMIT;
\echo FIRST_SECURITY_ADMIN_PROVISIONING_COMMITTED
