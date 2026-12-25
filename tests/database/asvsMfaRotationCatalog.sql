-- Read-only definitions/catalog only; never selects application/user rows.
BEGIN READ ONLY;
SELECT n.nspname AS schema,p.proname AS name,pg_get_function_identity_arguments(p.oid) AS identity_args,pg_get_functiondef(p.oid) AS definition
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname IN ('public','private')
AND (p.proname IN ('consume_sms_mfa_challenge_v3','get_my_auth_access_state_v3','get_my_app_bootstrap_v1','is_current_session_fully_authorized','get_my_canonical_mfa_state','spark_session_is_live_v1','spark_realtime_authorize_v1')
OR p.proname ILIKE '%mfa%grant%' OR p.proname ILIKE '%mfa%required%' OR p.proname ILIKE '%mfa%access%' OR p.proname ILIKE '%session%issu%')
ORDER BY schema,name,identity_args;
SELECT table_schema,table_name,column_name,data_type,column_default,is_nullable
FROM information_schema.columns
WHERE table_schema IN ('public','private') AND (
 table_name ILIKE '%mfa%grant%' OR table_name ILIKE '%mfa%factor%'
 OR table_name='custom_mfa_challenges' OR table_name ILIKE '%mfa%policy%'
 OR (table_name IN('profiles','security_settings','system_settings') AND column_name ILIKE '%mfa%'))
ORDER BY table_schema,table_name,ordinal_position;
SELECT n.nspname AS schema,c.relname AS relation,con.conname,pg_get_constraintdef(con.oid) AS definition
FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN('public','private') AND (c.relname ILIKE '%mfa%grant%' OR c.relname ILIKE '%mfa%factor%' OR c.relname='custom_mfa_challenges')
ORDER BY schema,relation,con.conname;
ROLLBACK;
