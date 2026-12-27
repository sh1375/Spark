-- Disposable native SMS LOGIN-only schema fixture. Exact auth tables come
-- from real GoTrue migrations. Reviewed app functions are extracted separately.
-- These app table shapes contain synthetic rows, observed MFA catalog columns,
-- and minimum structural compatibility for unused enrollment branch references.
-- No fake OTP, grant or canonical authorization functions. No production data.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator NOINHERIT LOGIN;
GRANT anon,authenticated,service_role TO authenticator;
CREATE SCHEMA private;
GRANT USAGE ON SCHEMA public,private,auth TO anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE SQL STABLE AS $f$
 SELECT COALESCE(NULLIF(current_setting('request.jwt.claims',true),''),'{}')::jsonb
$f$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL STABLE AS $f$
 SELECT NULLIF(auth.jwt()->>'sub','')::uuid
$f$;
CREATE TABLE public.profiles(
 user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 full_name text,account_status text,is_active boolean,profile_completion_status text,registration_source text,
 auth_epoch bigint DEFAULT 0,is_admin boolean DEFAULT false,is_security_admin boolean DEFAULT false,
 mfa_method text,mfa_enrollment_required boolean DEFAULT false,updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.session_security_state(
 session_id uuid PRIMARY KEY,user_id uuid,auth_epoch bigint,idle_expiry_at timestamptz,
 absolute_expiry_at timestamptz,revoked_at timestamptz,revoke_reason text
);
CREATE TABLE private.password_gateway_session_authorizations(
 session_id uuid PRIMARY KEY,user_id uuid NOT NULL,login_method text,identifier_hash text,
 ip_hash text,auth_session_created_at timestamptz
);
CREATE TABLE public.session_probe(id int PRIMARY KEY);
INSERT INTO public.session_probe VALUES(1);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_security_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_probe ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.session_probe TO authenticated;
CREATE POLICY probe_read ON public.session_probe TO authenticated USING(true);
CREATE TABLE public.custom_mfa_factors(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 factor_type text NOT NULL,factor_status text DEFAULT 'pending',
 phone_hash text,metadata jsonb DEFAULT '{}',created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now()
);
CREATE TABLE public.custom_mfa_challenges(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 factor_id uuid REFERENCES public.custom_mfa_factors(id) ON DELETE CASCADE,
 factor_type text NOT NULL,otp_hash text,status text DEFAULT 'pending',
 attempt_count integer DEFAULT 0,max_attempts integer DEFAULT 5,resend_count integer DEFAULT 0,max_resends integer DEFAULT 3,
 expires_at timestamptz NOT NULL,consumed_at timestamptz,session_id uuid NOT NULL,created_at timestamptz DEFAULT now(),
 ip_hash text,resend_available_at timestamptz,target_hash text,challenge_purpose text,
 CHECK(challenge_purpose IN ('login','enrollment')),
 CHECK(status IN ('pending','consumed','expired','max_attempts'))
);
CREATE INDEX idx_custom_mfa_challenges_user ON public.custom_mfa_challenges(user_id,status);
CREATE TABLE public.custom_mfa_grants(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL,grant_type text DEFAULT 'custom_mfa',factor_type text NOT NULL,
 issued_at timestamptz DEFAULT now(),expires_at timestamptz NOT NULL,consumed_at timestamptz,revoked_at timestamptz,
 request_id uuid,metadata jsonb DEFAULT '{}',purpose text,
 CHECK(grant_type IN ('custom_mfa','recovery','login_mfa','mfa_stepup'))
);
CREATE INDEX idx_custom_mfa_grants_session ON public.custom_mfa_grants(user_id,session_id,revoked_at,expires_at);
ALTER TABLE public.custom_mfa_factors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_mfa_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_mfa_grants ENABLE ROW LEVEL SECURITY;
-- The exact consume function declares this rowtype and references enrollment
-- switch/audit tables. They are structural compatibility only; enrollment and
-- method-switch branches are NOT covered by this login-only acceptance.
CREATE TABLE public.mfa_switch_intents(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid,session_id uuid,from_method text,to_method text,
 status text,current_method_verified_at timestamptz,expires_at timestamptz,created_at timestamptz,completed_at timestamptz
);
CREATE TABLE public.security_audit_events(
 user_id uuid,actor_user_id uuid,target_user_id uuid,event_type text,event_category text,severity text,
 session_id uuid,result text,metadata jsonb
);
CREATE TABLE public.auth_security_settings(
 id int PRIMARY KEY,custom_mfa_max_attempts integer,custom_mfa_max_resends integer,custom_mfa_challenge_ttl_seconds integer
);
INSERT INTO public.auth_security_settings VALUES(1,5,3,300);
