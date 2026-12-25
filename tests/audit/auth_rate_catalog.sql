\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';
-- No row/credential access. Review these exact definitions before approving a
-- disposable fixture run. Hashes bind the approval to the actual functions.
SELECT p.oid::regprocedure AS signature, pg_get_function_result(p.oid) AS result,
       encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') AS definition_sha256,
       pg_get_functiondef(p.oid) AS definition
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname IN
 ('consume_password_login_rate_limit_v1','consume_phone_otp_login_rate_limit_v2')
ORDER BY 1;
SELECT c.oid::regclass AS relation, a.attname, format_type(a.atttypid,a.atttypmod) AS type,
       a.attnotnull, a.attidentity, pg_get_expr(d.adbin,d.adrelid) AS default_expression
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
WHERE n.nspname='private' AND c.relname ~ '(password_login|phone_otp_login).*rate_limit'
ORDER BY 1,a.attnum;
SELECT c.oid::regclass AS relation, t.tgname, pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname='private'
  AND c.relname ~ '(password_login|phone_otp_login).*rate_limit';
ROLLBACK;
