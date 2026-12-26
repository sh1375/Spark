-- TEST ONLY. Install only in disposable schema-backed native fixture.
-- Deliberate database marker required; no production test RPC is permissible.
CREATE FUNCTION public.spark_test_seed_sms_exchange_fixture(p_user_id uuid,p_session_id uuid,p_proof_hash text,p_expired boolean DEFAULT false,p_enrollment boolean DEFAULT false,p_generation bigint DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_challenge jsonb; v_result jsonb; v_otp text; v_phone text;
BEGIN
 IF current_setting('spark.sms_exchange_fixture',true) IS DISTINCT FROM 'enabled'
 OR NOT EXISTS(SELECT 1 FROM auth.users u JOIN auth.sessions a ON a.user_id=u.id
  WHERE u.id=p_user_id AND a.id=p_session_id AND u.email LIKE 'spark-sms-exchange-fixture-%@example.invalid'
  AND a.spark_auth_generation=p_generation)
 THEN RAISE EXCEPTION 'Disposable fixture only' USING ERRCODE='42501'; END IF;
 v_otp:=encode(extensions.digest('synthetic-otp:'||p_session_id::text,'sha256'),'hex');
 v_phone:=encode(extensions.digest('synthetic-factor:'||p_user_id::text,'sha256'),'hex');
 PERFORM set_config('app.account_lifecycle_write','true',true);
 INSERT INTO public.profiles(user_id,full_name,is_admin,account_status,is_active,profile_completion_status,registration_source,mfa_method,mfa_enrollment_required)
 VALUES(p_user_id,'Disposable SMS exchange fixture',false,'ACTIVE',true,'COMPLETE','imported',CASE WHEN p_enrollment THEN NULL ELSE 'sms' END,true)
 ON CONFLICT(user_id) DO UPDATE SET full_name=excluded.full_name,is_admin=false,account_status='ACTIVE',is_active=true,
 profile_completion_status='COMPLETE',registration_source='imported',mfa_method=excluded.mfa_method,mfa_enrollment_required=true;
 PERFORM set_config('app.account_lifecycle_write','false',true);
 IF NOT EXISTS(SELECT 1 FROM public.custom_mfa_factors WHERE user_id=p_user_id AND factor_type='sms' AND factor_status IN ('active','pending')) THEN
  INSERT INTO public.custom_mfa_factors(user_id,factor_type,factor_status,phone_hash,metadata) VALUES(p_user_id,'sms',CASE WHEN p_enrollment THEN 'pending' ELSE 'active' END,v_phone,'{}');
 END IF;
 INSERT INTO public.session_security_state(session_id,user_id,auth_epoch,idle_expiry_at,absolute_expiry_at)
 SELECT p_session_id,p_user_id,p.auth_epoch,now()+interval '1 hour',now()+interval '2 hours' FROM public.profiles p WHERE p.user_id=p_user_id
 ON CONFLICT(session_id) DO UPDATE SET idle_expiry_at=excluded.idle_expiry_at,absolute_expiry_at=excluded.absolute_expiry_at,auth_epoch=excluded.auth_epoch;
 INSERT INTO private.password_gateway_session_authorizations(session_id,user_id,login_method,identifier_hash,ip_hash,auth_session_created_at)
 SELECT p_session_id,p_user_id,'email',encode(extensions.digest('fixture-email','sha256'),'hex'),encode(extensions.digest('fixture-ip','sha256'),'hex'),now()
 ON CONFLICT DO NOTHING;
 v_challenge:=public.create_sms_mfa_challenge_v3(p_user_id,p_session_id,v_otp,v_phone,CASE WHEN p_enrollment THEN 'enrollment' ELSE 'login' END);
 IF v_challenge->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Fixture challenge failed'; END IF;
 -- Exercise actual OTP negative path first on this disposable pending challenge.
 v_result:=public.spark_consume_sms_mfa_exchange_v1(p_user_id,p_session_id,(v_challenge->>'challenge_id')::uuid,repeat('0',64),p_generation,p_proof_hash);
 IF v_result->>'ok' IS DISTINCT FROM 'false' OR v_result->>'error' IS DISTINCT FROM 'INVALID_CODE'
 OR (SELECT attempt_count FROM public.custom_mfa_challenges WHERE id=(v_challenge->>'challenge_id')::uuid) IS DISTINCT FROM 1
 OR EXISTS(SELECT 1 FROM private.spark_sms_mfa_exchange_proofs WHERE proof_hash=p_proof_hash)
 THEN RAISE EXCEPTION 'Fixture wrong OTP behavior failed'; END IF;
 v_challenge:=public.create_sms_mfa_challenge_v3(p_user_id,p_session_id,v_otp,v_phone,CASE WHEN p_enrollment THEN 'enrollment' ELSE 'login' END);
 IF v_challenge->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Fixture fresh challenge failed'; END IF;
 v_result:=public.spark_consume_sms_mfa_exchange_v1(p_user_id,p_session_id,(v_challenge->>'challenge_id')::uuid,v_otp,p_generation,p_proof_hash);
 IF v_result->>'ok' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Fixture consume failed'; END IF;
 IF p_enrollment AND NOT EXISTS(SELECT 1 FROM public.profiles p JOIN public.custom_mfa_factors f ON f.user_id=p.user_id WHERE p.user_id=p_user_id AND p.mfa_method='sms' AND f.factor_type='sms' AND f.factor_status='active') THEN RAISE EXCEPTION 'Actual enrollment did not activate factor'; END IF;
 IF p_expired THEN UPDATE private.spark_sms_mfa_exchange_proofs SET expires_at=now()-interval '1 second'
 WHERE proof_hash=p_proof_hash AND user_id=p_user_id AND session_id=p_session_id; END IF;
 RETURN jsonb_build_object('ok',true);
END;
$$;
REVOKE ALL ON FUNCTION public.spark_test_seed_sms_exchange_fixture(uuid,uuid,text,boolean,boolean,bigint) FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.spark_test_seed_sms_exchange_fixture(uuid,uuid,text,boolean,boolean,bigint) TO service_role;
NOTIFY pgrst,'reload schema';
