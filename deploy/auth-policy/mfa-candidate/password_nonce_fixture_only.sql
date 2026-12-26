-- Test-only, newly created internal Docker fixture database.
DO $guard$
BEGIN
 IF current_setting('spark.password_nonce_fixture',true) IS DISTINCT FROM 'enabled'
 THEN RAISE EXCEPTION 'Disposable fixture only' USING ERRCODE='42501'; END IF;
END
$guard$;
CREATE FUNCTION public.spark_test_age_password_nonce(p_user_id uuid,p_session_id uuid,p_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $f$
BEGIN
 IF current_setting('spark.password_nonce_fixture',true) IS DISTINCT FROM 'enabled'
 OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{56}$'
 OR NOT EXISTS(SELECT 1 FROM auth.users u JOIN auth.sessions s ON s.user_id=u.id
 WHERE u.id=p_user_id AND s.id=p_session_id AND u.email LIKE 'spark-password-fixture-%@example.invalid')
 THEN RAISE EXCEPTION 'Disposable fixture only' USING ERRCODE='42501'; END IF;
 UPDATE auth.sessions SET created_at=now()-interval '25 hours' WHERE id=p_session_id AND user_id=p_user_id;
 UPDATE auth.users SET reauthentication_token=p_hash,reauthentication_sent_at=now() WHERE id=p_user_id;
 RETURN true;
END
$f$;
REVOKE ALL ON FUNCTION public.spark_test_age_password_nonce(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.spark_test_age_password_nonce(uuid,uuid,text) TO service_role;
