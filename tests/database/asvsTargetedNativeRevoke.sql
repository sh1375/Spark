-- TEST DATABASE ONLY. Synthetic sessions/refresh tokens, roll back.
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
SET LOCAL statement_timeout='30s';
CREATE TEMP TABLE targeted_fixture AS SELECT n, gen_random_uuid() uid,gen_random_uuid() sid FROM generate_series(1,5)n;
GRANT SELECT ON targeted_fixture TO service_role;
INSERT INTO auth.users(id,email,created_at,updated_at,raw_app_meta_data,raw_user_meta_data)
SELECT uid,uid::text||'@example.invalid',now(),now(),'{}','{}' FROM targeted_fixture;
INSERT INTO public.profiles(user_id,full_name,account_status,is_active,is_admin,is_security_admin,profile_completion_status,registration_source)
SELECT uid,'Disposable revocation fixture','ACTIVE',true,n=5,n=5,'COMPLETE','imported' FROM targeted_fixture;
INSERT INTO auth.sessions(id,user_id,created_at,updated_at,aal)
 SELECT sid,CASE WHEN n IN (2,3) THEN (SELECT uid FROM targeted_fixture WHERE n=1) ELSE uid END,now(),now(),'aal1' FROM targeted_fixture;
INSERT INTO public.session_security_state(session_id,user_id,auth_epoch,idle_expiry_at,absolute_expiry_at)
 SELECT s.id,s.user_id,p.auth_epoch,now()+interval '1 hour',now()+interval '2 hours'
 FROM auth.sessions s JOIN public.profiles p ON p.user_id=s.user_id
 WHERE s.id IN(SELECT sid FROM targeted_fixture WHERE n IN(1,2,4,5));
DO $$
DECLARE r record;
BEGIN
 FOR r IN SELECT s.id,s.user_id FROM auth.sessions s WHERE s.id IN(SELECT sid FROM targeted_fixture)
 LOOP
   EXECUTE format('INSERT INTO auth.refresh_tokens(token,user_id,session_id,revoked,created_at,updated_at) VALUES(%L,%L,%L,false,now(),now())',gen_random_uuid()::text,r.user_id,r.id);
 END LOOP;
END $$;
SET LOCAL ROLE service_role;
DO $$
DECLARE r jsonb; target uuid:=(SELECT uid FROM targeted_fixture WHERE n=1);
 sid1 uuid:=(SELECT sid FROM targeted_fixture WHERE n=1);
 sid2 uuid:=(SELECT sid FROM targeted_fixture WHERE n=2);
 outsider uuid:=(SELECT uid FROM targeted_fixture WHERE n=4);
 sid4 uuid:=(SELECT sid FROM targeted_fixture WHERE n=4);
 admin uuid:=(SELECT uid FROM targeted_fixture WHERE n=5);
BEGIN
 r:=public.revoke_session_security_state(sid2,outsider,'synthetic wrong owner');
 ASSERT r->>'ok'='false','foreign revoke accepted';
 r:=public.revoke_session_security_state(sid2,target,'synthetic user revoke');
 ASSERT r->>'ok'='true','local target revoke failed';
 -- session 3 has no Spark state; it must still be removed by revoke-other.
 r:=public.revoke_other_sessions(target,sid1);
 ASSERT r->>'ok'='true' AND (r->>'revoked_count')::int=1,'native-only session not counted';
 r:=public.admin_revoke_user_session(target,outsider,sid4,'synthetic invalid administrator');
 ASSERT r->>'ok'='false','non-admin revoke accepted';
 r:=public.admin_revoke_user_session(admin,outsider,sid4,'synthetic authorized administrator revoke');
 ASSERT r->>'ok'='true','admin revoke failed';
END $$;
RESET ROLE;
DO $$ BEGIN
 ASSERT NOT EXISTS(SELECT 1 FROM auth.sessions WHERE id IN (SELECT sid FROM targeted_fixture WHERE n IN(2,3,4))), 'revoked native sessions survived';
 ASSERT NOT EXISTS(SELECT 1 FROM auth.refresh_tokens WHERE session_id IN (SELECT sid FROM targeted_fixture WHERE n IN(2,3,4))), 'revoked refresh tokens survived';
 ASSERT (SELECT count(*) FROM auth.sessions WHERE id IN(SELECT sid FROM targeted_fixture WHERE n IN(1,5)))=2,'kept or unrelated session deleted';
 ASSERT (SELECT count(*) FROM auth.refresh_tokens WHERE session_id IN(SELECT sid FROM targeted_fixture WHERE n IN(1,5)))=2,'kept or unrelated refresh token deleted';
 ASSERT EXISTS(SELECT 1 FROM public.security_audit_events WHERE actor_user_id=(SELECT uid FROM targeted_fixture WHERE n=5) AND target_user_id=(SELECT uid FROM targeted_fixture WHERE n=4) AND event_type='admin_session_revoke' AND result='success'),'admin audit missing';
END $$;
ROLLBACK;
