-- Disposable fixture extension for exact reviewed canonical authorization/method switch.
-- No live configuration values or application data.
ALTER TABLE public.profiles ADD COLUMN locked_until timestamptz;
ALTER TABLE public.auth_security_settings
 ADD COLUMN require_profile_completion boolean NOT NULL DEFAULT true,
 ADD COLUMN mfa_policy text NOT NULL DEFAULT 'optional' CHECK(mfa_policy IN ('disabled','optional','required')),
 ADD COLUMN allow_totp_mfa boolean NOT NULL DEFAULT true,
 ADD COLUMN custom_mfa_enabled boolean NOT NULL DEFAULT true,
 ADD COLUMN custom_mfa_required boolean NOT NULL DEFAULT false,
 ADD COLUMN custom_mfa_allowed_factors text[] NOT NULL DEFAULT ARRAY['sms']::text[],
 ADD COLUMN session_management_enabled boolean NOT NULL DEFAULT true;
CREATE TABLE private.password_gateway_enforcement(id boolean PRIMARY KEY,enabled boolean NOT NULL,enforced_after timestamptz);
INSERT INTO private.password_gateway_enforcement VALUES(true,true,now()-interval '1 day');
CREATE TABLE public.sms_providers(id integer PRIMARY KEY,is_active boolean NOT NULL);
-- Synthetic enabled provider row: no endpoint, account or real phone delivery.
INSERT INTO public.sms_providers VALUES(1,true);
ALTER TABLE public.custom_mfa_factors ADD CONSTRAINT fixture_mfa_factor_unique UNIQUE(user_id,factor_type);
ALTER TABLE public.mfa_switch_intents ALTER COLUMN id SET DEFAULT gen_random_uuid(),ALTER COLUMN created_at SET DEFAULT now();
-- The login fixture already provides PRIMARY KEY(id); retain it and add only
-- the additional canonical constraints below.
ALTER TABLE public.mfa_switch_intents ADD CONSTRAINT fixture_switch_methods CHECK(from_method IN ('totp','sms') AND to_method IN ('totp','sms') AND from_method<>to_method),
 ADD CONSTRAINT fixture_switch_state CHECK(status IN ('pending_stepup','ready','pending_enrollment','completed','expired','cancelled')),
 ADD CONSTRAINT fixture_switch_user FOREIGN KEY(user_id) REFERENCES auth.users(id) ON DELETE CASCADE,
 ADD CONSTRAINT fixture_switch_session FOREIGN KEY(session_id) REFERENCES auth.sessions(id) ON DELETE CASCADE;
