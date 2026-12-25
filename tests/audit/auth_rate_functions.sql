\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout='15s';
SET LOCAL search_path=pg_catalog;
SELECT pg_get_functiondef(p.oid)||';'
FROM pg_proc p WHERE oid IN (
 'public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure,
 'public.consume_phone_otp_login_rate_limit_v2(text,text,text,integer,integer,integer)'::regprocedure
) ORDER BY oid;
SELECT format('ALTER FUNCTION %s OWNER TO %I;',p.oid::regprocedure,pg_get_userbyid(p.proowner))
FROM pg_proc p WHERE oid IN (
 'public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure,
 'public.consume_phone_otp_login_rate_limit_v2(text,text,text,integer,integer,integer)'::regprocedure
);
SELECT format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role;',p.oid::regprocedure)
FROM pg_proc p WHERE oid IN (
 'public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure,
 'public.consume_phone_otp_login_rate_limit_v2(text,text,text,integer,integer,integer)'::regprocedure
);
SELECT format('GRANT %s ON FUNCTION %s TO %s%s;',x.privilege_type,p.oid::regprocedure,
 CASE WHEN x.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(x.grantee)) END,
 CASE WHEN x.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) x
WHERE p.oid IN (
 'public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure,
 'public.consume_phone_otp_login_rate_limit_v2(text,text,text,integer,integer,integer)'::regprocedure
);
ROLLBACK;
