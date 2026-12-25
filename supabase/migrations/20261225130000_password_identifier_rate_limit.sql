-- ASVS 6.3.1: add a method/identifier cap across IPs, retaining legacy pair/IP.
-- Exact reviewed native definition; fail closed on another installation's drift.
-- No data rewrite. CREATE OR REPLACE preserves function OID, owner and ACL.
DO $migration$
DECLARE
  target regprocedure := 'public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)'::regprocedure;
  original text := pg_get_functiondef(target);
  updated text;
  owner_before oid;
  acl_before aclitem[];
  decl_pattern text := 'v_pair_count[[:space:]]+integer[[:space:]]*;';
  pair_pattern text := 'PERFORM[[:space:]]+(?:pg_catalog[.])?pg_advisory_xact_lock[[:space:]]*[(][[:space:]]*v_pair_lock[[:space:]]*[)][[:space:]]*;';
  ip_pattern text := 'PERFORM[[:space:]]+(?:pg_catalog[.])?pg_advisory_xact_lock[[:space:]]*[(][[:space:]]*v_ip_lock[[:space:]]*[)][[:space:]]*;';
  decl_anchor text;
  pair_anchor text;
  ip_anchor text;
BEGIN
  IF encode(sha256(convert_to(original,'UTF8')),'hex') <> 'ea769505b9ab6fde1fe32e4bf3a2c1b26ba74e1e10f822edee2eedfb43694c24' THEN
    RAISE EXCEPTION 'BLOCKED: password limiter definition differs from reviewed baseline';
  END IF;
  SELECT proowner,proacl INTO owner_before,acl_before FROM pg_proc WHERE oid=target;
  IF regexp_count(original,decl_pattern,1,'i')<>1 OR regexp_count(original,pair_pattern,1,'i')<>1 OR regexp_count(original,ip_pattern,1,'i')<>1 THEN
    RAISE EXCEPTION 'BLOCKED: unique rate limiter anchors not found';
  END IF;
  decl_anchor := (regexp_match(original,decl_pattern,'i'))[1];
  pair_anchor := (regexp_match(original,pair_pattern,'i'))[1];
  ip_anchor := (regexp_match(original,ip_pattern,'i'))[1];
  IF strpos(original,pair_anchor)>=strpos(original,ip_anchor) THEN RAISE EXCEPTION 'BLOCKED: lock order mismatch'; END IF;
  updated := replace(original,decl_anchor,decl_anchor||E'\n  v_identifier_retry integer;');
  -- Two-int advisory locks have a separate keyspace from the original bigint
  -- pair/IP locks. Take this account lock first and retain original order.
  updated := replace(updated,pair_anchor,$account_lock$
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('spark-password-identifier-rate-v1'),
    pg_catalog.hashtext(p_method || '|' || p_identifier_hash)
  );
  $account_lock$||pair_anchor);
  -- The Nth most recent allowed event defines when fewer than N remain. Denied
  -- attempts do not insert, update timestamps or extend the window.
  updated := replace(updated,ip_anchor,ip_anchor||$account_limit$
  v_cutoff := pg_catalog.clock_timestamp() - (p_window_seconds || ' seconds')::interval;
  SELECT GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM
      (created_at + (p_window_seconds || ' seconds')::interval - pg_catalog.clock_timestamp())
    ))::integer)
  INTO v_identifier_retry
  FROM private.password_login_rate_limit
  WHERE method = p_method AND identifier_hash = p_identifier_hash AND created_at >= v_cutoff
  ORDER BY created_at DESC
  OFFSET (p_pair_limit - 1) LIMIT 1;
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('allowed', false,
      'retry_after_seconds', LEAST(p_window_seconds, v_identifier_retry));
  END IF;
  $account_limit$);
  EXECUTE updated;
  IF to_regprocedure('public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)')<>target OR
    NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=target AND proowner=owner_before AND proacl IS NOT DISTINCT FROM acl_before)
  THEN RAISE EXCEPTION 'BLOCKED: function identity/ACL changed'; END IF;
END
$migration$;

-- Existing pair indexes may start with method/identifier but include IP before
-- time. This index permits bounded newest-N lookup across IPs.
CREATE INDEX IF NOT EXISTS password_login_rate_limit_identifier_window_idx
ON private.password_login_rate_limit (method, identifier_hash, created_at DESC);
