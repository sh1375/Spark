-- ASVS 7.2.4 historical DDL fingerprint reconciliation.
-- TEST FIXTURE ONLY. Never apply under supabase/migrations or to Production.
-- The definitions are exact excerpts from the cited immutable GitHub commits.
-- Does not promote any fingerprint or modify the reviewed extractor allowlist.
-- Run through psql in a disposable, isolated fixture after installing schema
-- dependencies, setting the existing fixture database marker, and checking
-- container/network labels. No read of application/user data.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
DO $fixture$
BEGIN
 IF current_setting('spark.sms_exchange_fixture',true) IS DISTINCT FROM 'enabled'
 THEN RAISE EXCEPTION 'REFUSED: missing disposable SMS fixture marker'; END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='auth.sessions'::regclass
   AND attname='spark_auth_generation' AND NOT attisdropped)
 THEN RAISE EXCEPTION 'REFUSED: candidate native generation schema not installed'; END IF;
END
$fixture$;

-- Historical source 8b07050b4d5f7bfe2bed1942ba15fad8a1925244:supabase/migrations/20260914184500_align_registration_security_controls.sql
-- Git blob e70ff973063cecf1f867516b5c572be7d4f764a1
CREATE OR REPLACE FUNCTION private.evaluate_current_auth_access()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_base jsonb;
  v_uid uuid := auth.uid();
  v_session_id uuid;
  v_method text;
  v_session_aal text;
  v_jwt_aal text := auth.jwt() ->> 'aal';
  v_has_totp boolean := false;
  v_has_sms boolean := false;
  v_sms_granted boolean := false;
  v_required boolean := false;
  v_reason text;
  v_completion_status text;
BEGIN
  v_base := private.evaluate_current_auth_access_legacy();
  v_reason := v_base ->> 'reason_code';

  -- Legacy accounts have NOT_STARTED. Registration-time completion is represented
  -- by IN_PROGRESS; only that state should activate the registration completion gate.
  IF v_reason = 'PROFILE_COMPLETION_REQUIRED' AND v_uid IS NOT NULL THEN
    SELECT p.profile_completion_status
      INTO v_completion_status
    FROM public.profiles p
    WHERE p.user_id = v_uid
    LIMIT 1;

    IF COALESCE(v_completion_status, 'NOT_STARTED') <> 'IN_PROGRESS' THEN
      v_base := v_base || jsonb_build_object(
        'access_level', 'FULL',
        'reason_code', 'AUTHORIZED',
        'next_step', NULL
      );
      v_reason := 'AUTHORIZED';
    END IF;
  END IF;

  IF COALESCE(v_base ->> 'access_level', 'BLOCKED') = 'BLOCKED'
     OR (COALESCE(v_base ->> 'access_level', 'BLOCKED') = 'RESTRICTED'
         AND v_reason NOT IN ('MFA_ENROLLMENT_REQUIRED', 'MFA_CHALLENGE_REQUIRED', 'MFA_REQUIRED')) THEN
    RETURN v_base;
  END IF;
  IF v_uid IS NULL THEN RETURN v_base; END IF;
  BEGIN
    v_session_id := NULLIF(auth.jwt() ->> 'session_id', '')::uuid;
  EXCEPTION WHEN others THEN
    RETURN v_base;
  END;

  SELECT p.mfa_method, COALESCE(p.mfa_enrollment_required, false)
    INTO v_method, v_required
  FROM public.profiles p
  WHERE p.user_id = v_uid;

  SELECT COALESCE(s.aal::text, '')
    INTO v_session_aal
  FROM auth.sessions s
  WHERE s.id = v_session_id AND s.user_id = v_uid;

  SELECT EXISTS (
    SELECT 1 FROM auth.mfa_factors f
    WHERE f.user_id = v_uid AND f.factor_type = 'totp' AND f.status = 'verified'
  ) INTO v_has_totp;

  SELECT EXISTS (
    SELECT 1 FROM public.custom_mfa_factors f
    WHERE f.user_id = v_uid AND f.factor_type = 'sms' AND f.factor_status = 'active'
  ) INTO v_has_sms;

  SELECT v_required OR COALESCE(s.mfa_policy, 'disabled') = 'required'
    INTO v_required
  FROM public.auth_security_settings s
  WHERE s.id = 1;

  IF v_method IS NULL THEN
    IF v_required THEN
      RETURN v_base || jsonb_build_object(
        'access_level', 'RESTRICTED', 'reason_code', 'MFA_ENROLLMENT_REQUIRED',
        'next_step', 'enroll_mfa', 'mfa_required', true, 'has_verified_totp', v_has_totp
      );
    END IF;
    RETURN v_base || jsonb_build_object(
      'access_level', 'FULL', 'reason_code', 'AUTHORIZED', 'next_step', NULL,
      'mfa_required', false, 'has_verified_totp', v_has_totp
    );
  END IF;

  IF v_method = 'totp' THEN
    IF NOT v_has_totp THEN
      RETURN v_base || jsonb_build_object(
        'access_level', 'RESTRICTED', 'reason_code', 'MFA_ENROLLMENT_REQUIRED',
        'next_step', 'enroll_mfa', 'mfa_required', true, 'has_verified_totp', false
      );
    END IF;
    IF COALESCE(v_session_aal, '') <> 'aal2' OR COALESCE(v_jwt_aal, '') <> 'aal2' THEN
      RETURN v_base || jsonb_build_object(
        'access_level', 'RESTRICTED', 'reason_code', 'MFA_CHALLENGE_REQUIRED',
        'next_step', 'verify_mfa', 'mfa_required', true, 'has_verified_totp', true
      );
    END IF;
    RETURN v_base || jsonb_build_object(
      'access_level', 'FULL', 'reason_code', 'AUTHORIZED', 'next_step', NULL,
      'mfa_required', true, 'has_verified_totp', true
    );
  END IF;

  IF NOT v_has_sms THEN
    RETURN v_base || jsonb_build_object(
      'access_level', 'BLOCKED', 'reason_code', 'MFA_FACTOR_INVALID',
      'next_step', 'login', 'mfa_required', true, 'has_verified_totp', v_has_totp
    );
  END IF;

  SELECT public.has_active_login_sms_mfa_grant(v_uid, v_session_id)
    INTO v_sms_granted;
  IF NOT v_sms_granted THEN
    RETURN v_base || jsonb_build_object(
      'access_level', 'RESTRICTED', 'reason_code', 'MFA_REQUIRED',
      'next_step', 'verify_custom_mfa', 'mfa_required', true, 'has_verified_totp', v_has_totp
    );
  END IF;

  RETURN v_base || jsonb_build_object(
    'access_level', 'FULL', 'reason_code', 'AUTHORIZED', 'next_step', NULL,
    'mfa_required', true, 'has_verified_totp', v_has_totp
  );
END;
$$;

-- Historical source 4598757f774e4af2c3fb669915d5cf73d2c4b13c:supabase/migrations/20260914225500_fix_mfa_switch_target_policy.sql
-- Git blob bbd6c98a0781d510fc0204664be72cd822f32d97
CREATE OR REPLACE FUNCTION private.begin_mfa_method_switch_impl(p_to_method text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_session uuid;
  v_from text;
  v_id uuid;
  v_epoch bigint;
  v_account_status text;
  v_is_active boolean;
  v_is_security_admin boolean := false;
  v_user_requires_mfa boolean := false;
  v_has_totp boolean := false;
  v_has_phone boolean := false;
  v_policy text := 'disabled';
  v_allow_totp boolean := false;
  v_sms_allowed boolean := false;
  v_totp_selectable boolean := false;
BEGIN
  IF v_uid IS NULL OR p_to_method NOT IN ('totp', 'sms') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'INVALID_REQUEST');
  END IF;

  BEGIN
    v_session := NULLIF(auth.jwt() ->> 'session_id', '')::uuid;
  EXCEPTION WHEN others THEN
    RETURN jsonb_build_object('ok', false, 'error', 'SESSION_INVALID');
  END;

  SELECT
    p.mfa_method,
    COALESCE(p.auth_epoch, 1),
    p.account_status,
    p.is_active,
    COALESCE(p.is_security_admin, false),
    COALESCE(p.mfa_enrollment_required, false)
  INTO
    v_from,
    v_epoch,
    v_account_status,
    v_is_active,
    v_is_security_admin,
    v_user_requires_mfa
  FROM public.profiles p
  WHERE p.user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND OR v_is_active IS NOT TRUE OR v_account_status <> 'ACTIVE' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'ACCOUNT_NOT_ACTIVE');
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.sessions a
    JOIN public.session_security_state s
      ON s.session_id = a.id
     AND s.user_id = a.user_id
    WHERE a.id = v_session
      AND a.user_id = v_uid
      AND (a.not_after IS NULL OR a.not_after > now())
      AND s.revoked_at IS NULL
      AND s.idle_expiry_at > now()
      AND s.absolute_expiry_at > now()
      AND s.auth_epoch = v_epoch
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'SESSION_INVALID');
  END IF;

  IF v_from IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'NO_ACTIVE_MFA');
  END IF;

  IF v_from = p_to_method THEN
    RETURN jsonb_build_object('ok', true, 'already_active', true, 'mfa_method', v_from);
  END IF;

  SELECT EXISTS(
    SELECT 1
    FROM auth.mfa_factors f
    WHERE f.user_id = v_uid
      AND f.factor_type = 'totp'
      AND f.status = 'verified'
  ) INTO v_has_totp;

  SELECT EXISTS(
    SELECT 1
    FROM auth.users u
    WHERE u.id = v_uid
      AND u.phone IS NOT NULL
      AND btrim(u.phone) <> ''
      AND u.phone_confirmed_at IS NOT NULL
  ) INTO v_has_phone;

  SELECT
    COALESCE(s.mfa_policy, 'disabled'),
    COALESCE(s.allow_totp_mfa, false),
    COALESCE(s.custom_mfa_enabled, false)
      AND 'sms' = ANY(COALESCE(s.custom_mfa_allowed_factors, ARRAY[]::text[]))
      AND EXISTS(SELECT 1 FROM public.sms_providers sp WHERE sp.is_active IS TRUE)
  INTO v_policy, v_allow_totp, v_sms_allowed
  FROM public.auth_security_settings s
  WHERE s.id = 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'SETTINGS_NOT_FOUND');
  END IF;

  v_totp_selectable :=
    v_has_totp
    OR v_is_security_admin
    OR (
      v_allow_totp
      AND (v_policy <> 'disabled' OR v_user_requires_mfa)
    );

  IF p_to_method = 'totp' AND NOT v_totp_selectable THEN
    RETURN jsonb_build_object('ok', false, 'error', 'TOTP_NOT_AVAILABLE');
  END IF;

  IF p_to_method = 'sms' AND (NOT v_sms_allowed OR NOT v_has_phone) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', CASE WHEN NOT v_has_phone THEN 'PHONE_NOT_CONFIRMED' ELSE 'SMS_MFA_NOT_AVAILABLE' END
    );
  END IF;

  UPDATE public.mfa_switch_intents
  SET status = CASE WHEN expires_at <= now() THEN 'expired' ELSE 'cancelled' END
  WHERE user_id = v_uid
    AND status IN ('pending_stepup', 'ready', 'pending_enrollment');

  INSERT INTO public.mfa_switch_intents(
    user_id, session_id, from_method, to_method, status, expires_at
  ) VALUES (
    v_uid, v_session, v_from, p_to_method, 'pending_stepup', now() + interval '10 minutes'
  )
  RETURNING id INTO v_id;

  INSERT INTO public.security_audit_events(
    user_id, actor_user_id, target_user_id,
    event_type, event_category, severity,
    session_id, result, metadata
  ) VALUES (
    v_uid, v_uid, v_uid,
    'mfa_method_switch_started', 'mfa', 'info',
    v_session, 'success',
    jsonb_build_object('from_method', v_from, 'to_method', p_to_method, 'intent_id', v_id::text)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'intent_id', v_id,
    'from_method', v_from,
    'to_method', p_to_method,
    'requires_current_factor_proof', true
  );
EXCEPTION WHEN unique_violation THEN
  RETURN jsonb_build_object('ok', false, 'error', 'SWITCH_IN_PROGRESS');
END;
$function$;

-- Historical source 7386267c8bd4fbff6400d3f58c973b605f9aa0f6:supabase/migrations/20260914224500_user_selectable_mfa_method.sql
-- Git blob a4c04ac5757ab1afdebf040a3069990b3892fe27
CREATE OR REPLACE FUNCTION public.guard_canonical_mfa_method()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.mfa_method IS NOT NULL
       AND COALESCE(current_setting('app.mfa_method_write', true), '') <> 'true'
       AND COALESCE(current_setting('app.account_lifecycle_write', true), '') <> 'true'
    THEN
      RAISE EXCEPTION 'mfa_method must be changed through the canonical MFA flow'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.mfa_method IS DISTINCT FROM OLD.mfa_method
     AND COALESCE(current_setting('app.mfa_method_write', true), '') <> 'true'
     AND COALESCE(current_setting('app.account_lifecycle_write', true), '') <> 'true'
  THEN
    RAISE EXCEPTION 'mfa_method must be changed through the canonical MFA flow'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

-- Match Python extractor: pg_get_functiondef(...).strip(), UTF-8 SHA-256.
-- Return only metadata; raw definitions and data are never emitted.
SELECT p.oid::regprocedure::text AS signature,
 encode(sha256(convert_to(regexp_replace(pg_get_functiondef(p.oid),
   '^[[:space:]]+|[[:space:]]+$','','g'),'UTF8')),'hex') AS full_sha256,
 encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body_sha256
FROM pg_proc p
WHERE p.oid IN (
 'private.evaluate_current_auth_access()'::regprocedure,
 'private.begin_mfa_method_switch_impl(text)'::regprocedure,
 'public.guard_canonical_mfa_method()'::regprocedure
)
ORDER BY signature;
ROLLBACK;
