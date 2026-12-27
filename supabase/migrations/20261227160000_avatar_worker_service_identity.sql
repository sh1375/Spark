-- Dedicated role for the background avatar processor. No login, no RLS bypass,
-- no membership in the privileged service_role. Keep existing service_role
-- grants for the in-process Edge avatar pipeline; migrate that independently.
DO $role$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='spark_avatar_worker') THEN
    CREATE ROLE spark_avatar_worker NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname='spark_avatar_worker'
    AND (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
  ) OR EXISTS (
    SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname='spark_avatar_worker'
  ) THEN
    RAISE EXCEPTION 'Unsafe existing avatar worker role';
  END IF;
END $role$;
GRANT spark_avatar_worker TO authenticator;
GRANT USAGE ON SCHEMA public, storage TO spark_avatar_worker;

DO $rpc$
DECLARE signature text; f regprocedure;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.claim_avatar_cleanup_job(text)',
    'public.claim_next_avatar_job(text)',
    'public.complete_avatar_job(uuid,text,text,text)',
    'public.fail_avatar_cleanup_job(uuid,text,text,boolean)',
    'public.fail_avatar_job(uuid,text,text,boolean)',
    'public.heartbeat_avatar_cleanup_job(uuid,text)',
    'public.heartbeat_avatar_job(uuid,text)',
    'public.mark_avatar_cleanup_progress(uuid,text,boolean,boolean)',
    'public.reclaim_avatar_cleanup_jobs()',
    'public.reclaim_avatar_jobs()'
  ] LOOP
    f := to_regprocedure(signature);
    IF f IS NULL THEN RAISE EXCEPTION 'Avatar worker prerequisite RPC missing: %',signature; END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO spark_avatar_worker',f);
  END LOOP;
  -- RLS must already be enabled. Never expose a whole Storage table by accident.
  IF NOT coalesce((SELECT relrowsecurity FROM pg_class WHERE oid='storage.objects'::regclass),false)
     OR NOT coalesce((SELECT relrowsecurity FROM pg_class WHERE oid='storage.buckets'::regclass),false)
  THEN RAISE EXCEPTION 'Storage RLS prerequisite missing'; END IF;
END $rpc$;

GRANT SELECT ON storage.buckets TO spark_avatar_worker;
GRANT SELECT, INSERT, DELETE ON storage.objects TO spark_avatar_worker;

-- Both permissive and restrictive policies protect against any broader PUBLIC
-- policy now or introduced later. The background worker never updates objects.
DROP POLICY IF EXISTS spark_avatar_worker_bucket_select ON storage.buckets;
DROP POLICY IF EXISTS spark_avatar_worker_bucket_boundary ON storage.buckets;
CREATE POLICY spark_avatar_worker_bucket_select ON storage.buckets FOR SELECT TO spark_avatar_worker
  USING (id IN ('avatar-quarantine','avatars'));
CREATE POLICY spark_avatar_worker_bucket_boundary ON storage.buckets AS RESTRICTIVE FOR SELECT TO spark_avatar_worker
  USING (id IN ('avatar-quarantine','avatars'));

DROP POLICY IF EXISTS spark_avatar_worker_object_select ON storage.objects;
DROP POLICY IF EXISTS spark_avatar_worker_object_select_boundary ON storage.objects;
DROP POLICY IF EXISTS spark_avatar_worker_object_insert ON storage.objects;
DROP POLICY IF EXISTS spark_avatar_worker_object_insert_boundary ON storage.objects;
DROP POLICY IF EXISTS spark_avatar_worker_object_delete ON storage.objects;
DROP POLICY IF EXISTS spark_avatar_worker_object_delete_boundary ON storage.objects;
DROP POLICY IF EXISTS spark_avatar_worker_object_update_boundary ON storage.objects;
CREATE POLICY spark_avatar_worker_object_select ON storage.objects FOR SELECT TO spark_avatar_worker
  USING (bucket_id IN ('avatar-quarantine','avatars'));
CREATE POLICY spark_avatar_worker_object_select_boundary ON storage.objects AS RESTRICTIVE FOR SELECT TO spark_avatar_worker
  USING (bucket_id IN ('avatar-quarantine','avatars'));
CREATE POLICY spark_avatar_worker_object_insert ON storage.objects FOR INSERT TO spark_avatar_worker
  WITH CHECK (bucket_id='avatars' AND name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$');
CREATE POLICY spark_avatar_worker_object_insert_boundary ON storage.objects AS RESTRICTIVE FOR INSERT TO spark_avatar_worker
  WITH CHECK (bucket_id='avatars' AND name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$');
CREATE POLICY spark_avatar_worker_object_delete ON storage.objects FOR DELETE TO spark_avatar_worker
  USING (bucket_id IN ('avatar-quarantine','avatars'));
CREATE POLICY spark_avatar_worker_object_delete_boundary ON storage.objects AS RESTRICTIVE FOR DELETE TO spark_avatar_worker
  USING (bucket_id IN ('avatar-quarantine','avatars'));
CREATE POLICY spark_avatar_worker_object_update_boundary ON storage.objects AS RESTRICTIVE FOR UPDATE TO spark_avatar_worker
  USING (false) WITH CHECK (false);

-- A pre-existing role with additional grants must not silently gain privileged
-- access. ACL inherited from PUBLIC is at most anonymous baseline; compare to anon.
DO $scope$
DECLARE item record;
BEGIN
  FOR item IN SELECT c.oid, n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('public','auth','storage','private') AND c.relkind IN ('r','p','v','m','f')
        AND c.oid NOT IN ('storage.objects'::regclass,'storage.buckets'::regclass)
  LOOP
    IF EXISTS (SELECT 1 FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
      WHERE has_table_privilege('spark_avatar_worker', item.oid, p)
        AND NOT has_table_privilege('anon',item.oid,p))
    THEN RAISE EXCEPTION 'Unexpected avatar worker table grant: %.%',item.nspname,item.relname; END IF;
  END LOOP;
  IF has_table_privilege('spark_avatar_worker','storage.objects','UPDATE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_table_privilege('spark_avatar_worker','storage.buckets','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
  THEN RAISE EXCEPTION 'Unexpected avatar worker storage grant'; END IF;
  FOR item IN SELECT p.oid, p.proname, n.nspname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN ('public','auth','storage','private')
      AND p.oid NOT IN (
        'public.claim_avatar_cleanup_job(text)'::regprocedure,'public.claim_next_avatar_job(text)'::regprocedure,
        'public.complete_avatar_job(uuid,text,text,text)'::regprocedure,'public.fail_avatar_cleanup_job(uuid,text,text,boolean)'::regprocedure,
        'public.fail_avatar_job(uuid,text,text,boolean)'::regprocedure,'public.heartbeat_avatar_cleanup_job(uuid,text)'::regprocedure,
        'public.heartbeat_avatar_job(uuid,text)'::regprocedure,'public.mark_avatar_cleanup_progress(uuid,text,boolean,boolean)'::regprocedure,
        'public.reclaim_avatar_cleanup_jobs()'::regprocedure,'public.reclaim_avatar_jobs()'::regprocedure)
  LOOP
    IF has_function_privilege('spark_avatar_worker',item.oid,'EXECUTE')
       AND NOT has_function_privilege('anon',item.oid,'EXECUTE')
    THEN RAISE EXCEPTION 'Unexpected avatar worker RPC grant: %.%',item.nspname,item.proname; END IF;
  END LOOP;
END $scope$;
NOTIFY pgrst, 'reload schema';
