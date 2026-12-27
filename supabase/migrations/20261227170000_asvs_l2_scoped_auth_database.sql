-- Separate NOLOGIN capabilities for each direct-DB authentication component.
-- Provision unique logins and TLS only after isolated acceptance; no passwords
-- or persistent connection credentials are part of this migration.
CREATE ROLE spark_password_gateway NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE spark_account_flow NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE spark_sms_handoff NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE spark_password_gateway SET statement_timeout='5s';
ALTER ROLE spark_account_flow SET statement_timeout='5s';
ALTER ROLE spark_sms_handoff SET statement_timeout='5s';
CREATE SCHEMA spark_worker_api;
REVOKE ALL ON SCHEMA spark_worker_api FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA spark_worker_api TO spark_password_gateway,spark_account_flow,spark_sms_handoff;

-- Password gateway: only exact identifier lookup; never raw metadata or hashes.
CREATE FUNCTION spark_worker_api.password_resolve_profile(p_method text,p_identifier text)
RETURNS TABLE(user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT p.user_id FROM public.profiles p
 WHERE length(p_identifier) BETWEEN 1 AND 256
 AND ((p_method='username' AND p.normalized_username=p_identifier)
   OR (p_method='email' AND p.normalized_email=p_identifier))
 LIMIT 2
$$;
CREATE FUNCTION spark_worker_api.password_auth_identity(p_user_id uuid)
RETURNS TABLE(id uuid,email text,phone text,email_confirmed_at timestamptz,phone_confirmed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT u.id,u.email::text,u.phone::text,u.email_confirmed_at,u.phone_confirmed_at
 FROM auth.users u WHERE u.id=p_user_id AND u.deleted_at IS NULL LIMIT 1
$$;
CREATE FUNCTION spark_worker_api.password_session_settings()
RETURNS TABLE(session_management_enabled boolean,session_idle_timeout_minutes integer,session_absolute_lifetime_minutes integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT s.session_management_enabled,s.session_idle_timeout_minutes::integer,s.session_absolute_lifetime_minutes::integer
 FROM public.auth_security_settings s WHERE s.id=1 LIMIT 1
$$;
CREATE FUNCTION spark_worker_api.password_login_methods()
RETURNS TABLE(username_login boolean,email_login boolean,phone_login boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.username_login,m.email_login,m.phone_login FROM public.get_public_login_methods() m
$$;
CREATE FUNCTION spark_worker_api.password_context_read(p_code text,p_state text)
RETURNS TABLE(login_method text,target_user_id uuid,identifier_hash text,ip_hash text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT c.login_method,c.target_user_id,c.identifier_hash,c.ip_hash FROM private.spark_password_code_gateway_context c
 WHERE c.code_hash=p_code AND c.state_hash=p_state AND c.expires_at>clock_timestamp()-interval '10 minutes' LIMIT 1
$$;
CREATE FUNCTION spark_worker_api.password_context_write(p_code text,p_state text,p_method text,p_user uuid,p_identifier text,p_ip text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 DELETE FROM private.spark_password_code_gateway_context WHERE code_hash IN (
   SELECT code_hash FROM private.spark_password_code_gateway_context WHERE expires_at<clock_timestamp()-interval '10 minutes' ORDER BY expires_at LIMIT 256 FOR UPDATE SKIP LOCKED);
 INSERT INTO private.spark_password_code_gateway_context(code_hash,state_hash,login_method,target_user_id,identifier_hash,ip_hash,expires_at)
 VALUES(p_code,p_state,p_method,p_user,p_identifier,p_ip,clock_timestamp()+interval '120 seconds');
END
$$;
-- Exact previously reviewed Auth service RPC signatures. No direct table or
-- schema access to private/auth for any dedicated worker.
GRANT EXECUTE ON FUNCTION public.get_phone_auth_config(),
 public.record_auth_failure(uuid,text,text),
 public.resolve_phone_password_login_v1(text),
 public.authorize_password_gateway_session_v1(uuid,uuid,text,text,text),
 public.register_session_security_state_v2(uuid,uuid,integer,integer,text,text),
 public.record_session_connection_service_v1(uuid,uuid,jsonb),
 public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)
TO spark_password_gateway;

-- Account initiation/attempt budgets keep the existing atomic business logic.
CREATE FUNCTION spark_worker_api.account_start(p_ip text,p_grant text,p_kind text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n integer;
BEGIN
 INSERT INTO private.spark_account_start_rate(ip_hash,window_id,starts)
 VALUES(p_ip,floor(extract(epoch from clock_timestamp())/300)::bigint,1)
 ON CONFLICT(ip_hash,window_id) DO UPDATE SET starts=spark_account_start_rate.starts+1
 WHERE spark_account_start_rate.starts<60 RETURNING starts INTO n;
 IF n IS NULL THEN RETURN false; END IF;
 DELETE FROM private.spark_account_start_rate WHERE window_id<floor(extract(epoch from clock_timestamp())/300)::bigint-1;
 DELETE FROM private.spark_account_flows WHERE coalesce(flow_expires_at,grant_expires_at)<=clock_timestamp();
 INSERT INTO private.spark_account_flows(grant_hash,kind,grant_expires_at)
 VALUES(p_grant,p_kind,clock_timestamp()+interval '90 seconds');
 RETURN true;
END
$$;
CREATE FUNCTION spark_worker_api.account_redeem(p_grant text,p_flow text,p_kind text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE private.spark_account_flows SET flow_hash=p_flow,stage='ready',flow_expires_at=clock_timestamp()+interval '15 minutes'
 WHERE grant_hash=p_grant AND kind=p_kind AND stage='start' AND flow_hash IS NULL AND grant_expires_at>clock_timestamp();
 RETURN FOUND;
END
$$;
CREATE FUNCTION spark_worker_api.account_reserve(p_flow text,p_kind text,p_step text,p_challenge uuid,p_lease uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF p_lease IS NULL OR p_flow IS NULL THEN RETURN false; END IF;
 UPDATE private.spark_account_flows SET lease=p_lease,lease_until=clock_timestamp()+interval '70 seconds',
 requests=requests+case when p_step='request' then 1 else 0 end,
 verifies=verifies+case when p_step='verify' then 1 else 0 end,
 completes=completes+case when p_step='complete' then 1 else 0 end
 WHERE flow_hash=p_flow AND kind=p_kind AND flow_expires_at>clock_timestamp()
 AND (lease_until IS NULL OR lease_until<=clock_timestamp())
 AND ((p_step='request' AND stage IN ('ready','challenge') AND requests<4)
 OR (p_step='verify' AND stage='challenge' AND verifies<10 AND challenge_id=p_challenge)
 OR (p_step='complete' AND kind='reset' AND stage='verified' AND completes<3 AND challenge_id=p_challenge));
 RETURN FOUND;
END
$$;
CREATE FUNCTION spark_worker_api.account_finish(p_flow text,p_lease uuid,p_stage text,p_challenge uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 UPDATE private.spark_account_flows SET stage=p_stage,challenge_id=case when p_stage='challenge' then p_challenge else challenge_id end
 WHERE flow_hash=p_flow AND lease=p_lease AND lease_until>clock_timestamp() AND flow_expires_at>clock_timestamp()
 AND ((p_stage='challenge' AND stage IN ('ready','challenge') AND p_challenge IS NOT NULL)
   OR (p_stage='verified' AND kind='reset' AND stage='challenge')
   OR (p_stage='done' AND ((kind='register' AND stage='challenge') OR (kind='reset' AND stage='verified'))));
 RETURN FOUND;
END
$$;
CREATE FUNCTION spark_worker_api.account_release(p_flow text,p_lease uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE private.spark_account_flows SET lease=NULL,lease_until=NULL WHERE flow_hash=p_flow AND lease=p_lease
$$;

-- SMS handoff service: only encrypted, single-use, exact-match capability.
CREATE FUNCTION spark_worker_api.sms_issue(p_code text,p_state text,p_challenge text,p_iv text,p_ciphertext text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 DELETE FROM private.spark_native_sms_codes WHERE expires_at<=clock_timestamp();
 INSERT INTO private.spark_native_sms_codes(code_hash,state_hash,code_challenge,iv,ciphertext,expires_at)
 VALUES(p_code,p_state,p_challenge,p_iv,p_ciphertext,clock_timestamp()+interval '90 seconds');
END
$$;
CREATE FUNCTION spark_worker_api.sms_consume(p_code text,p_state text,p_challenge text)
RETURNS TABLE(iv text,ciphertext text) LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$
 DELETE FROM private.spark_native_sms_codes c WHERE c.code_hash=p_code AND c.state_hash=p_state AND c.code_challenge=p_challenge AND c.expires_at>clock_timestamp() RETURNING c.iv,c.ciphertext
$$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA spark_worker_api FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION spark_worker_api.password_resolve_profile(text,text),spark_worker_api.password_auth_identity(uuid),
 spark_worker_api.password_session_settings(),spark_worker_api.password_login_methods(),
 spark_worker_api.password_context_read(text,text),spark_worker_api.password_context_write(text,text,text,uuid,text,text) TO spark_password_gateway;
GRANT EXECUTE ON FUNCTION spark_worker_api.account_start(text,text,text),spark_worker_api.account_redeem(text,text,text),
 spark_worker_api.account_reserve(text,text,text,uuid,uuid),spark_worker_api.account_finish(text,uuid,text,uuid),
 spark_worker_api.account_release(text,uuid) TO spark_account_flow;
GRANT EXECUTE ON FUNCTION spark_worker_api.sms_issue(text,text,text,text,text),spark_worker_api.sms_consume(text,text,text) TO spark_sms_handoff;
-- NO direct private/auth schema access or roles with administrative inheritance.
DO $guard$
DECLARE role_name text;
BEGIN
 FOREACH role_name IN ARRAY ARRAY['spark_password_gateway','spark_account_flow','spark_sms_handoff'] LOOP
   IF pg_has_role(role_name,'service_role','MEMBER') OR has_schema_privilege(role_name,'private','USAGE') OR has_schema_privilege(role_name,'auth','USAGE')
     THEN RAISE EXCEPTION 'Unsafe auth worker role: %',role_name; END IF;
 END LOOP;
END $guard$;
