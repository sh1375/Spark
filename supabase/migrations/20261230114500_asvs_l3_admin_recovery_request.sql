-- Administrator requests recovery; only the account owner completes the
-- existing verified-phone recovery flow. No password, OTP, recovery token,
-- or active session is created, changed, or exposed by the admin request.
-- Existing target-bound TOTP proof and privilege hierarchy remain mandatory.
CREATE OR REPLACE FUNCTION public.spark_complete_admin_recovery_request_v1(p_target uuid,p_proof uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE
 actor uuid := auth.uid();
 approval jsonb;
BEGIN
 IF actor IS NULL OR p_target IS NULL OR p_proof IS NULL
 OR NOT COALESCE(private.is_current_session_fully_authorized(),false)
 OR NOT COALESCE(public.spark_session_is_live_v1(),false)
 OR NOT COALESCE(private.spark_admin_phone_change_allowed_v1(actor,p_target),false)
 THEN RETURN jsonb_build_object('ok',false,'error','PASSWORD_RESET_ACCESS'); END IF;

 -- Avoid recording a recovery request when the current self-service path
 -- cannot be used. Do not lock or invalidate this account.
 IF NOT EXISTS (
   SELECT 1 FROM public.auth_security_settings s
   WHERE s.id=1 AND s.recovery_enabled IS TRUE AND s.unified_recovery_enabled IS TRUE
 ) OR NOT EXISTS (
   SELECT 1 FROM public.profiles p
   WHERE p.user_id=p_target AND p.is_active IS TRUE AND p.account_status='ACTIVE'
   AND p.phone_verified_at IS NOT NULL AND COALESCE(p.normalized_phone,'') ~ '^\+989[0-9]{9}$'
 ) THEN
   RETURN jsonb_build_object('ok',false,'error','PASSWORD_RECOVERY_UNAVAILABLE');
 END IF;

 -- Consume the same fresh, action-specific proof; any failure inserting the
 -- notification or audit row rolls back the consume in this transaction.
 approval := public.spark_consume_admin_password_reset_v1(p_target,p_proof);
 IF NOT COALESCE((approval->>'ok')::boolean,false) THEN RETURN approval; END IF;

 INSERT INTO public.notifications(user_id,title,message,type,read)
 VALUES(p_target,'درخواست بازیابی رمز عبور',
 'مدیر امنیت سازمان درخواست بازیابی رمز عبور شما را ثبت کرده است. فقط خودتان از طریق گزینه فراموشی رمز عبور در صفحه رسمی ورود سامانه و تلفن ثبت‌شده اقدام کنید. رمز یا کد تأیید خود را با هیچ فردی به اشتراک نگذارید. در صورت ناشناس بودن این درخواست با مدیر امنیت تماس بگیرید.',
 'system',false);
 INSERT INTO public.audit_log(user_id,module,action,entity_name,entity_id,details,severity)
 VALUES(actor,'security','admin_password_recovery_requested','user',p_target,
 'Administrator requested user-controlled password recovery; credentials and sessions unchanged','warning');
 RETURN jsonb_build_object('ok',true);
END $$;

REVOKE ALL ON FUNCTION public.spark_complete_admin_recovery_request_v1(uuid,uuid)
 FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.spark_complete_admin_recovery_request_v1(uuid,uuid) TO authenticated;
NOTIFY pgrst,'reload schema';
