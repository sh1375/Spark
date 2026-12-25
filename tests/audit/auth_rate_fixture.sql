\set ON_ERROR_STOP on
\if :fixture_verified
\else
\quit 65
\endif
BEGIN;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '30s';
SELECT set_config('spark.asvs.password_definition', :'password_sha', true),
       set_config('spark.asvs.otp_definition', :'otp_sha', true) IS NOT NULL AS fixture_expected_set,
       set_config('spark.asvs.rate_mode', :'mode', true) IS NOT NULL AS fixture_mode_set
\gset
DO $preflight$
DECLARE f regprocedure; expected text; r regclass;
BEGIN
 FOR f,expected IN VALUES
 ('public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure,
  current_setting('spark.asvs.password_definition')),
 ('public.consume_phone_otp_login_rate_limit_v2(text,text,text,integer,integer,integer)'::regprocedure,
  current_setting('spark.asvs.otp_definition'))
 LOOP
   IF expected !~ '^[0-9a-f]{64}$' OR
      encode(sha256(convert_to(pg_get_functiondef(f),'UTF8')),'hex') <> expected THEN
     RAISE EXCEPTION 'BLOCKED: reviewed RPC definition mismatch';
   END IF;
   IF has_function_privilege('anon',f,'EXECUTE') OR has_function_privilege('authenticated',f,'EXECUTE')
      OR NOT has_function_privilege('service_role',f,'EXECUTE') THEN
     RAISE EXCEPTION 'BLOCKED: RPC execution boundary mismatch signature=% anon=% authenticated=% service=%', f, has_function_privilege('anon',f,'EXECUTE'), has_function_privilege('authenticated',f,'EXECUTE'), has_function_privilege('service_role',f,'EXECUTE');
   END IF;
 END LOOP;
 IF pg_get_function_result('public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure) NOT IN ('json','jsonb') THEN
   RAISE EXCEPTION 'BLOCKED: password result shape mismatch';
 END IF;
 IF pg_get_function_result('public.consume_phone_otp_login_rate_limit_v2(text,text,text,integer,integer,integer)'::regprocedure)
      <> 'TABLE(allowed boolean, retry_after_seconds integer)' THEN
   RAISE EXCEPTION 'BLOCKED: OTP result shape mismatch';
 END IF;
 FOR r IN VALUES ('private.password_login_rate_limit'::regclass), ('private.phone_otp_login_rate_limit_v2'::regclass)
 LOOP
   IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=r AND NOT tgisinternal) THEN
      RAISE EXCEPTION 'BLOCKED: unreviewed table trigger';
   END IF;
   IF has_table_privilege('anon',r,'SELECT,INSERT,UPDATE,DELETE') OR has_table_privilege('authenticated',r,'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'BLOCKED: private rate table grants mismatch relation=% anon=% authenticated=%', r, has_table_privilege('anon',r,'SELECT,INSERT,UPDATE,DELETE'), has_table_privilege('authenticated',r,'SELECT,INSERT,UPDATE,DELETE');
   END IF;
 END LOOP;
 IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='private.password_login_rate_limit'::regclass AND attname='identifier_hash' AND atttypid='text'::regtype)
 OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='private.password_login_rate_limit'::regclass AND attname='ip_hash' AND atttypid='text'::regtype)
 OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='private.password_login_rate_limit'::regclass AND attname='created_at' AND atttypid='timestamptz'::regtype)
 OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='private.phone_otp_login_rate_limit_v2'::regclass AND attname='phone_hash' AND atttypid='text'::regtype)
 OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='private.phone_otp_login_rate_limit_v2'::regclass AND attname='ip_hash' AND atttypid='text'::regtype)
 OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='private.phone_otp_login_rate_limit_v2'::regclass AND attname='created_at' AND atttypid='timestamptz'::regtype) THEN
   RAISE EXCEPTION 'BLOCKED: rate table schema mismatch';
 END IF;
END
$preflight$;
CREATE FUNCTION pg_temp.key(seed text,label text) RETURNS text LANGUAGE sql
AS $$ SELECT encode(sha256(convert_to(seed||'|'||label,'UTF8')),'hex') $$;
CREATE FUNCTION pg_temp.consume(kind text, purpose text, account text, ip text, lim_account int, lim_ip int, seconds int, expected bool)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE result jsonb; retry int;
BEGIN
 IF kind='password' THEN
   SELECT to_jsonb(public.consume_password_login_rate_limit_v1(purpose,account,ip,lim_account,lim_ip,seconds)) INTO STRICT result;
 ELSE
   SELECT to_jsonb(r) INTO STRICT result FROM public.consume_phone_otp_login_rate_limit_v2(purpose,account,ip,lim_account,lim_ip,seconds) r;
 END IF;
 IF (result->>'allowed')::boolean IS DISTINCT FROM expected THEN RAISE EXCEPTION 'FAIL: % % expected allowed=%',kind,purpose,expected; END IF;
 retry := (result->>'retry_after_seconds')::int;
 IF NOT expected AND (retry IS NULL OR retry<1 OR retry>seconds+1) THEN RAISE EXCEPTION 'FAIL: invalid retry-after % %',kind,purpose; END IF;
END $$;
DO $test$
DECLARE c record; seed text; a text; ip text; other text; j int; target regclass; key_column text; changed bigint; legacy bool; pair_account text; pair_ip text;
BEGIN
 FOR c IN SELECT * FROM (VALUES
 ('password','username',10,50,900),('password','email',10,50,900),('password','phone',10,50,900),
 ('otp','phone_otp_login_request',3,30,900),('otp','phone_otp_login_request',1,10,30),
 ('otp','phone_otp_login_request',1,10,300),('otp','phone_otp_login_verify',10,100,900),
 ('otp','phone_otp_login_verify',5,30,60)
 ) v(kind,purpose,account_limit,ip_limit,seconds)
 LOOP
   seed := gen_random_uuid()::text;
   a := pg_temp.key(seed,'account');
   ip := pg_temp.key(seed,'ip');
   target := CASE WHEN c.kind='password' THEN 'private.password_login_rate_limit'::regclass ELSE 'private.phone_otp_login_rate_limit_v2'::regclass END;
   key_column := CASE WHEN c.kind='password' THEN 'identifier_hash' ELSE 'phone_hash' END;
   legacy := c.kind='password' AND current_setting('spark.asvs.rate_mode')='legacy';
   IF c.kind='password' THEN
     pair_account := pg_temp.key(seed,'pair-account'); pair_ip := pg_temp.key(seed,'pair-ip');
     FOR j IN 1..c.account_limit LOOP
       PERFORM pg_temp.consume(c.kind,c.purpose,pair_account,pair_ip,c.account_limit,c.ip_limit,c.seconds,true);
     END LOOP;
     PERFORM pg_temp.consume(c.kind,c.purpose,pair_account,pair_ip,c.account_limit,c.ip_limit,c.seconds,false);
     RAISE NOTICE 'PASSWORD_PAIR_PASS %',c.purpose;
   END IF;
   -- Independent account limit: different IP hash on each request.
   FOR j IN 1..c.account_limit LOOP
     PERFORM pg_temp.consume(c.kind,c.purpose,a,pg_temp.key(seed,'acct-ip-'||j),c.account_limit,c.ip_limit,c.seconds,true);
   END LOOP;
   PERFORM pg_temp.consume(c.kind,c.purpose,a,pg_temp.key(seed,'acct-ip-denied'),c.account_limit,c.ip_limit,c.seconds,legacy);
   IF legacy THEN RAISE NOTICE 'PASSWORD_DISTRIBUTED_IDENTIFIER_FAIL % (legacy accepted excess)',c.purpose; END IF;
   -- Independent IP limit: different account hash on each request.
   FOR j IN 1..c.ip_limit LOOP
     PERFORM pg_temp.consume(c.kind,c.purpose,pg_temp.key(seed,'ip-acct-'||j),ip,c.account_limit,c.ip_limit,c.seconds,true);
   END LOOP;
   PERFORM pg_temp.consume(c.kind,c.purpose,pg_temp.key(seed,'ip-acct-denied'),ip,c.account_limit,c.ip_limit,c.seconds,false);
   -- Unrelated account+IP still work.
   PERFORM pg_temp.consume(c.kind,c.purpose,pg_temp.key(seed,'other-account'),pg_temp.key(seed,'other-ip'),c.account_limit,c.ip_limit,c.seconds,true);
   -- Age ONLY the exact synthetic rows. Disallowed requests must not have inserted
   -- rows; reset is observed through the native RPC, not through deleting rows.
   EXECUTE format('UPDATE %s SET created_at=clock_timestamp()-make_interval(secs=>$1) WHERE %I=$2 OR ip_hash=$3',target,key_column)
      USING c.seconds+5,a,ip;
   GET DIAGNOSTICS changed = ROW_COUNT;
   IF changed <> c.account_limit+c.ip_limit+ (CASE WHEN legacy THEN 1 ELSE 0 END) THEN RAISE EXCEPTION 'FAIL: unexpected limiter row count % %',c.kind,c.purpose; END IF;
   PERFORM pg_temp.consume(c.kind,c.purpose,a,pg_temp.key(seed,'acct-reset'),c.account_limit,c.ip_limit,c.seconds,true);
   PERFORM pg_temp.consume(c.kind,c.purpose,pg_temp.key(seed,'ip-reset'),ip,c.account_limit,c.ip_limit,c.seconds,true);
   IF legacy THEN
     RAISE NOTICE 'AUTH_RATE_LEGACY_GAP % % pair/IP/reset=pass distributed_identifier=FAIL',c.kind,c.purpose;
   ELSE
     RAISE NOTICE 'AUTH_RATE_PASS % % account=% ip=% window=% reset=pass',c.kind,c.purpose,c.account_limit,c.ip_limit,c.seconds;
   END IF;
 END LOOP;
END $test$;
ROLLBACK;
\echo AUTH_RATE_FIXTURE_ROLLBACK_PASS
