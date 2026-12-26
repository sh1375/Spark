-- READ-ONLY, disposable fixture metadata comparison. Do not execute live.
-- Expected values are copied unchanged from extract_sms_reviewed_canonical.py
-- at commit 27905bb423baf13156c412df8306c72740df9930; no acceptance change.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout='15s';
DO $fixture$
BEGIN
 IF current_setting('spark.sms_exchange_fixture',true) IS DISTINCT FROM 'enabled'
 THEN RAISE EXCEPTION 'REFUSED: missing disposable SMS fixture marker'; END IF;
END
$fixture$;
WITH expected(signature,expected_sha256) AS (
 VALUES
 ('private.evaluate_current_auth_access_legacy()','8538a2569f29bb5f42dfb3948dd0062990c731123ba77cffd2d44df290b129f8'),
 ('private.evaluate_current_auth_access()','b8bad8049fac2d4a970d49fc43bb43c062d1887994ca1338f6eb947f00285bc6'),
 ('private.get_my_auth_access_state_v3()','a1785cfc7e9a129d7e60048d3996e241bccf65081aa8b8f59449c55fabed805c'),
 ('public.get_my_auth_access_state_v3()','9ed568810cf0c68e3d05a862c13a0846fdbbc5160cd24eaf977245d1d2fd258d'),
 ('private.begin_mfa_method_switch_impl(text)','570414d2f9400c7b92ce432177639c67a693e8284300ca84fcc4d40073479162'),
 ('public.begin_mfa_method_switch(text)','5c99fece0bf7265ceec198a243fa504650223a59aa0f029fdadbe8c36b3be0a0'),
 ('private.confirm_mfa_method_switch_current_impl(uuid)','6e1cd821943a74c44d490bb0ffe0490e02d47c5d6295e23e2543960e3b3e7ca4'),
 ('public.confirm_mfa_method_switch_current(uuid)','d4d490701c75655285de60216925fbd93262836a0ac3ba961fae2d746a9e3a43'),
 ('public.consume_mfa_challenge_rate_limit(uuid,uuid,text,integer,integer,integer,integer)','e7737e2a41cab6e3c0f18fd774d2fcd9bbd4bb1c28053d321f9bd8558d785cd5'),
 ('public.enroll_sms_factor_from_auth_phone(uuid,text)','98388f57a28a43a2fb494653e6425e41d3c7c87c2a77f786d82aeae4ee961e02'),
 ('public.get_custom_mfa_readiness()','c66ff46e85ad397cfad5f512e0870cf621cd3ef6b9a003929d72e790815c940e'),
 ('public.guard_canonical_mfa_method()','417951ff8ffe674f6fa27bf955ee66c0a9691e52ccfa0f019681f8882cac24dd'),
 ('public.spark_realtime_authorize_v1()','fe894ffbfeb4619de3ca45fe046e8be6a26b39d9729b43a1e938d30e373182cf')
), actual AS (
 SELECT e.*,CASE WHEN p.oid IS NOT NULL THEN
  encode(sha256(convert_to(regexp_replace(pg_get_functiondef(p.oid),
    '^[[:space:]]+|[[:space:]]+$','','g'),'UTF8')),'hex') END AS actual_sha256
 FROM expected e LEFT JOIN pg_proc p ON p.oid=to_regprocedure(e.signature)
)
SELECT signature, expected_sha256, actual_sha256,
 CASE WHEN actual_sha256 IS NULL THEN 'MISSING'
      WHEN actual_sha256=expected_sha256 THEN 'MATCH'
      ELSE 'DRIFT' END AS result
FROM actual ORDER BY signature;
ROLLBACK;
