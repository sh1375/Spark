\set ON_ERROR_STOP on
-- Disposable synthetic PostgreSQL fixture only; no real user data, credentials
-- or external requests. The Vault API stub tests integration and grants, not
-- deployed extension encryption.
BEGIN;
SET LOCAL plpgsql.check_asserts=on;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA vault;
CREATE TABLE vault.secrets(id uuid PRIMARY KEY, secret text, name text UNIQUE);
CREATE VIEW vault.decrypted_secrets AS SELECT id,secret AS decrypted_secret FROM vault.secrets;
CREATE FUNCTION vault.create_secret(text,text,text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid:=gen_random_uuid();
BEGIN INSERT INTO vault.secrets VALUES(v,$1,$2);RETURN v;END $$;
CREATE FUNCTION vault.update_secret(uuid,text) RETURNS void LANGUAGE sql AS $$UPDATE vault.secrets SET secret=$2 WHERE id=$1$$;
\ir ../../supabase/migrations/20261228011500_bale_safir.sql
\ir ../../supabase/migrations/20261228032200_bale_safir_file_policy.sql
DO $test$
BEGIN
  ASSERT NOT has_schema_privilege('authenticated','spark_safir','USAGE');
  ASSERT NOT has_table_privilege('authenticated','spark_safir.settings','SELECT');
  ASSERT NOT has_function_privilege('anon','public.spark_safir_config_service(text,uuid,bigint,text)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','public.spark_safir_claim_service(uuid,text,bigint,jsonb,text)','EXECUTE');
  ASSERT NOT has_function_privilege('authenticated','public.spark_safir_complete_service(uuid,uuid,text,text,integer)','EXECUTE');
END $test$;
SET LOCAL ROLE service_role;
DO $test$
DECLARE a uuid:='10000000-0000-4000-8000-000000000001'; b uuid:='10000000-0000-4000-8000-000000000002';
  rid uuid:='20000000-0000-4000-8000-000000000001'; uid uuid:='30000000-0000-4000-8000-000000000001';
  fp text:=repeat('a',64); c jsonb; revision bigint; req jsonb; claim jsonb; batch jsonb;
BEGIN
  c:=public.spark_safir_config_service('status',a);
  ASSERT c->>'enabled'='false' AND NOT c?'api_key';
  c:=public.spark_safir_config_service('save',a,1234,'synthetic-only-key');
  ASSERT c->>'configured'='true' AND c->>'enabled'='false' AND NOT c?'api_key';
  BEGIN
    PERFORM public.spark_safir_claim_service(a,'send',(c->>'revision')::bigint,jsonb_build_array(jsonb_build_object('id',rid,'fingerprint',fp)));
    RAISE EXCEPTION 'disabled send admitted';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
  c:=public.spark_safir_config_service('enable',a);revision:=(c->>'revision')::bigint;
  ASSERT c->>'enabled'='true' AND NOT c?'api_key';
  ASSERT public.spark_safir_config_service('read',a)->>'api_key'='synthetic-only-key';
  req:=jsonb_build_array(jsonb_build_object('id',rid,'fingerprint',fp));
  claim:=public.spark_safir_claim_service(a,'send',revision,req);
  ASSERT claim#>>'{0,claimed}'='true';
  claim:=public.spark_safir_claim_service(a,'send',revision,req);
  ASSERT claim#>>'{0,claimed}'='false' AND claim#>>'{0,state}'='reserved';
  ASSERT public.spark_safir_complete_service(a,rid,'sent','fixture-message');
  claim:=public.spark_safir_claim_service(a,'send',revision,req);
  ASSERT claim#>>'{0,claimed}'='false' AND claim#>>'{0,state}'='sent';
  BEGIN
    PERFORM public.spark_safir_claim_service(b,'send',revision,req);
    RAISE EXCEPTION 'cross-actor replay admitted';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
  BEGIN
    PERFORM public.spark_safir_claim_service(a,'send',revision,jsonb_build_array(jsonb_build_object('id',rid,'fingerprint',repeat('b',64))));
    RAISE EXCEPTION 'changed payload accepted';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL; END;
  BEGIN
    PERFORM public.spark_safir_claim_service(a,'send',revision,jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'fingerprint',fp)),'unknown-file');
    RAISE EXCEPTION 'unverified external file identifier accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
  req:=jsonb_build_array(jsonb_build_object('id',uid,'fingerprint',fp,'file_kind','documents','file_bytes',123));
  claim:=public.spark_safir_claim_service(a,'upload',revision,req);
  ASSERT claim#>>'{0,claimed}'='true';
  ASSERT public.spark_safir_complete_service(a,uid,'uploaded','fixture-file');
  ASSERT public.spark_safir_file_metadata_service(a,revision,'fixture-file')=jsonb_build_object('kind','documents','bytes',123);
  ASSERT public.spark_safir_file_metadata_service(b,revision,'fixture-file') IS NULL;
  BEGIN
    PERFORM public.spark_safir_claim_service(b,'send',revision,jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'fingerprint',fp)),'fixture-file');
    RAISE EXCEPTION 'cross-user media accepted';
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
  claim:=public.spark_safir_claim_service(a,'send',revision,jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'fingerprint',fp)),'fixture-file');
  ASSERT claim#>>'{0,claimed}'='true';
  SELECT jsonb_agg(jsonb_build_object('id',gen_random_uuid(),'fingerprint',fp)) INTO batch FROM generate_series(1,20);
  BEGIN
    PERFORM public.spark_safir_claim_service(a,'send',revision,batch);
    RAISE EXCEPTION 'budget bypassed';
  EXCEPTION WHEN SQLSTATE 'PT429' THEN NULL; END;
  c:=public.spark_safir_config_service('save',a,1234,'synthetic-only-key-rotated');
  ASSERT c->>'enabled'='false';
  ASSERT NOT (public.spark_safir_config_service('status',a)?'api_key');
END $test$;
RESET ROLE;
ROLLBACK;
