-- TEST DATABASE ONLY. Synthetic account/session; transaction rolled back.
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
SET LOCAL statement_timeout='30s';
CREATE TEMP TABLE live_session_fixture AS SELECT gen_random_uuid() AS uid, gen_random_uuid() AS s1, gen_random_uuid() AS s2;
GRANT SELECT ON live_session_fixture TO authenticated;
INSERT INTO auth.users(id,email,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
SELECT uid,uid::text||'@example.invalid',now(),now(),'{}','{}' FROM live_session_fixture;
INSERT INTO public.profiles(user_id,full_name,account_status,is_active,profile_completion_status,registration_source)
SELECT uid,'Isolated ASVS fixture','ACTIVE',true,'COMPLETE','imported' FROM live_session_fixture;
INSERT INTO auth.sessions(id,user_id,created_at,updated_at,aal)
SELECT s1,uid,now(),now(),'aal1' FROM live_session_fixture
UNION ALL SELECT s2,uid,now(),now(),'aal1' FROM live_session_fixture;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',uid,'session_id',s1,'role','authenticated','aal','aal1')::text,true) FROM live_session_fixture;
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 ASSERT public.spark_session_is_live_v1(),'healthy native session rejected';
 PERFORM public.spark_assert_live_session_v1();
END $$;
RESET ROLE;
-- GoTrue local logout deletes this native session; replay old JWT.
DELETE FROM auth.sessions WHERE id=(SELECT s1 FROM live_session_fixture);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 ASSERT NOT public.spark_session_is_live_v1(),'terminated native session accepted';
 BEGIN PERFORM public.spark_assert_live_session_v1(); RAISE EXCEPTION 'REST guard accepted stale token';
 EXCEPTION WHEN SQLSTATE 'PT401' THEN NULL; END;
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims',jsonb_build_object('sub',uid,'session_id',s2,'role','authenticated','aal','aal1')::text,true) FROM live_session_fixture;
SET LOCAL ROLE authenticated;
DO $$ BEGIN ASSERT public.spark_session_is_live_v1(),'local logout terminated second session'; END $$;
RESET ROLE;
UPDATE public.profiles SET account_status='SUSPENDED',is_active=false WHERE user_id=(SELECT uid FROM live_session_fixture);
SET LOCAL ROLE authenticated;
DO $$ BEGIN
 ASSERT NOT public.spark_session_is_live_v1(),'suspended account accepted';
 BEGIN PERFORM public.spark_assert_live_session_v1(); RAISE EXCEPTION 'REST guard accepted disabled account';
 EXCEPTION WHEN SQLSTATE 'PT401' THEN NULL; END;
END $$;
RESET ROLE;
DO $$ BEGIN
 ASSERT NOT EXISTS (
 SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE c.relrowsecurity AND c.relkind IN ('r','p')
 AND (n.nspname='public' OR (n.nspname='storage' AND c.relname IN ('objects','buckets')))
 AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='spark_live_session_v1' AND NOT p.polpermissive)
 ),'RLS coverage incomplete';
END $$;
ROLLBACK;
