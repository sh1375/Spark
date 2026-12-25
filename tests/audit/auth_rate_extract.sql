\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout='15s';
SET LOCAL search_path=pg_catalog;
SELECT set_config('spark.asvs.password_definition', :'password_sha', true) AS password_set,
       set_config('spark.asvs.otp_definition', :'otp_sha', true) AS otp_set
\gset
DO $guard$
DECLARE f regprocedure; expected text;
BEGIN
 FOR f,expected IN VALUES
 ('public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure,current_setting('spark.asvs.password_definition')),
 ('public.consume_phone_otp_login_rate_limit_v2(text,text,text,integer,integer,integer)'::regprocedure,current_setting('spark.asvs.otp_definition'))
 LOOP
 IF expected !~ '^[0-9a-f]{64}$' OR encode(sha256(convert_to(pg_get_functiondef(f),'UTF8')),'hex') <> expected THEN
 RAISE EXCEPTION 'BLOCKED: reviewed RPC definition mismatch';
 END IF;
 END LOOP;
END $guard$;
SELECT format('CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION %I;',pg_get_userbyid(nspowner)) FROM pg_namespace WHERE nspname='private';
SELECT format('ALTER SCHEMA private OWNER TO %I;',pg_get_userbyid(nspowner)) FROM pg_namespace WHERE nspname='private';
SELECT 'REVOKE ALL ON SCHEMA private FROM PUBLIC;';
SELECT format('GRANT %s ON SCHEMA private TO %s%s;',x.privilege_type,
 CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(x.grantee)) END,
 CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) x
WHERE n.nspname='private';
ROLLBACK;
