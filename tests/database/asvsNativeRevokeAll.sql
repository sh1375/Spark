-- TEST DATABASE ONLY. Synthetic user/session/refresh rows; rollback after assertions.
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
SET LOCAL statement_timeout='30s';
CREATE TEMP TABLE revoke_fixture AS SELECT n, gen_random_uuid() AS uid, gen_random_uuid() AS sid
 FROM generate_series(1,3) n;
GRANT SELECT ON revoke_fixture TO service_role;
INSERT INTO auth.users(id,email,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
SELECT uid,uid::text||'@example.invalid',now(),now(),'{}','{}' FROM revoke_fixture;
INSERT INTO public.profiles(user_id,full_name,account_status,is_active,profile_completion_status,registration_source)
SELECT uid,'Disposable revocation fixture','ACTIVE',true,'COMPLETE','imported' FROM revoke_fixture;
INSERT INTO auth.sessions(id,user_id,created_at,updated_at,aal)
 SELECT sid,uid,now(),now(),'aal1' FROM revoke_fixture;
-- Second native session for the target without a Spark session-state row.
UPDATE auth.sessions SET user_id=(SELECT uid FROM revoke_fixture WHERE n=1)
 WHERE id=(SELECT sid FROM revoke_fixture WHERE n=2);
INSERT INTO public.session_security_state(session_id,user_id,auth_epoch,idle_expiry_at,absolute_expiry_at)
 SELECT f.sid,f.uid,p.auth_epoch,now()+interval '1 hour',now()+interval '2 hours'
 FROM revoke_fixture f JOIN public.profiles p ON p.user_id=f.uid WHERE f.n=1;
DO $$
DECLARE r record;
BEGIN
 FOR r IN SELECT s.id,s.user_id FROM auth.sessions s WHERE s.id IN(SELECT sid FROM revoke_fixture)
 LOOP
   EXECUTE format('INSERT INTO auth.refresh_tokens(token,user_id,session_id,revoked,created_at,updated_at) VALUES(%L,%L,%L,false,now(),now())',gen_random_uuid()::text,r.user_id,r.id);
 END LOOP;
END $$;
SET LOCAL ROLE service_role;
DO $$
DECLARE r jsonb;
BEGIN
 r:=public.revoke_all_sessions((SELECT uid FROM revoke_fixture WHERE n=1));
 ASSERT r->>'ok'='true' AND (r->>'revoked_count')::int=2,'native and Spark sessions not both counted';
 r:=public.revoke_all_sessions((SELECT uid FROM revoke_fixture WHERE n=1));
 ASSERT r->>'ok'='true' AND (r->>'revoked_count')::int=0,'repeated revoke must be idempotent';
END $$;
RESET ROLE;
DO $$ BEGIN
 ASSERT NOT EXISTS(SELECT 1 FROM auth.sessions WHERE id IN (SELECT sid FROM revoke_fixture WHERE n IN(1,2))), 'target session survived';
 ASSERT NOT EXISTS(SELECT 1 FROM auth.refresh_tokens WHERE session_id IN (SELECT sid FROM revoke_fixture WHERE n IN(1,2))), 'target refresh token survived';
 ASSERT EXISTS(SELECT 1 FROM auth.sessions WHERE id=(SELECT sid FROM revoke_fixture WHERE n=3)), 'unrelated native session changed';
 ASSERT EXISTS(SELECT 1 FROM auth.refresh_tokens WHERE session_id=(SELECT sid FROM revoke_fixture WHERE n=3)), 'unrelated refresh token changed';
 ASSERT NOT EXISTS(SELECT 1 FROM public.session_security_state WHERE session_id=(SELECT sid FROM revoke_fixture WHERE n=1) AND revoked_at IS NULL),'target Spark session not revoked';
END $$;
ROLLBACK;
