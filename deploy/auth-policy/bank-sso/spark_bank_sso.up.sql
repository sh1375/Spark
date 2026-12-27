-- SSO state stays in the Auth database; no public REST grants.
CREATE TABLE IF NOT EXISTS {{ index .Options "Namespace" }}.spark_bank_sso_config (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 issuer text NOT NULL, client_id text NOT NULL, secret_cipher text NOT NULL,
 enabled boolean NOT NULL DEFAULT false, generation uuid NOT NULL DEFAULT gen_random_uuid(),
 identity_mode text NOT NULL DEFAULT 'subject' CHECK(identity_mode IN ('subject','personnel')),
 claim_name text NOT NULL DEFAULT 'sub', identity_scope text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS {{ index .Options "Namespace" }}.spark_bank_sso_links (
 issuer text NOT NULL, client_id text NOT NULL, identity_mode text NOT NULL CHECK(identity_mode IN ('subject','personnel')), subject_hash text NOT NULL CHECK(subject_hash ~ '^[0-9a-f]{64}$'),
 user_id uuid NOT NULL REFERENCES {{ index .Options "Namespace" }}.users(id) ON DELETE CASCADE,
 bound_subject_hash text CHECK(bound_subject_hash IS NULL OR bound_subject_hash ~ '^[0-9a-f]{64}
);
CREATE TABLE IF NOT EXISTS {{ index .Options "Namespace" }}.spark_bank_sso_flows (
 state_hash text PRIMARY KEY CHECK(state_hash ~ '^[0-9a-f]{64}$'),
 cookie_hash text NOT NULL, challenge text NOT NULL, verifier text NOT NULL, nonce text NOT NULL,
 generation uuid NOT NULL, expires_at timestamptz NOT NULL,
 callback_claimed boolean NOT NULL DEFAULT false, code_hash text UNIQUE,
 user_id uuid REFERENCES {{ index .Options "Namespace" }}.users(id) ON DELETE CASCADE, subject_hash text, lookup_hash text,
 consumed_at timestamptz, session_id uuid
);
CREATE INDEX IF NOT EXISTS spark_bank_sso_flow_expiry ON {{ index .Options "Namespace" }}.spark_bank_sso_flows(expires_at);
REVOKE ALL ON {{ index .Options "Namespace" }}.spark_bank_sso_config,{{ index .Options "Namespace" }}.spark_bank_sso_links,{{ index .Options "Namespace" }}.spark_bank_sso_flows FROM PUBLIC;
DO $spark_acl$
DECLARE role_name text;
BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON %I.spark_bank_sso_config,%I.spark_bank_sso_links,%I.spark_bank_sso_flows FROM %I','{{ index .Options "Namespace" }}','{{ index .Options "Namespace" }}','{{ index .Options "Namespace" }}',role_name);
 END LOOP;
END;
$spark_acl$;
ALTER TABLE {{ index .Options "Namespace" }}.spark_bank_sso_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{ index .Options "Namespace" }}.spark_bank_sso_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{ index .Options "Namespace" }}.spark_bank_sso_flows ENABLE ROW LEVEL SECURITY;
),
 PRIMARY KEY(issuer,client_id,identity_mode,subject_hash), UNIQUE(issuer,client_id,identity_mode,user_id), UNIQUE(issuer,client_id,identity_mode,bound_subject_hash)
);
CREATE TABLE IF NOT EXISTS {{ index .Options "Namespace" }}.spark_bank_sso_flows (
 state_hash text PRIMARY KEY CHECK(state_hash ~ '^[0-9a-f]{64}$'),
 cookie_hash text NOT NULL, challenge text NOT NULL, verifier text NOT NULL, nonce text NOT NULL,
 generation uuid NOT NULL, expires_at timestamptz NOT NULL,
 callback_claimed boolean NOT NULL DEFAULT false, code_hash text UNIQUE,
 user_id uuid REFERENCES {{ index .Options "Namespace" }}.users(id) ON DELETE CASCADE, subject_hash text,
 consumed_at timestamptz, session_id uuid
);
CREATE INDEX IF NOT EXISTS spark_bank_sso_flow_expiry ON {{ index .Options "Namespace" }}.spark_bank_sso_flows(expires_at);
REVOKE ALL ON {{ index .Options "Namespace" }}.spark_bank_sso_config,{{ index .Options "Namespace" }}.spark_bank_sso_links,{{ index .Options "Namespace" }}.spark_bank_sso_flows FROM PUBLIC;
DO $spark_acl$
DECLARE role_name text;
BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON %I.spark_bank_sso_config,%I.spark_bank_sso_links,%I.spark_bank_sso_flows FROM %I','{{ index .Options "Namespace" }}','{{ index .Options "Namespace" }}','{{ index .Options "Namespace" }}',role_name);
 END LOOP;
END;
$spark_acl$;
ALTER TABLE {{ index .Options "Namespace" }}.spark_bank_sso_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{ index .Options "Namespace" }}.spark_bank_sso_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE {{ index .Options "Namespace" }}.spark_bank_sso_flows ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS {{ index .Options "Namespace" }}.spark_bank_sso_sessions (
 session_id uuid PRIMARY KEY REFERENCES {{ index .Options "Namespace" }}.sessions(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES {{ index .Options "Namespace" }}.users(id) ON DELETE CASCADE
);
ALTER TABLE {{ index .Options "Namespace" }}.spark_bank_sso_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON {{ index .Options "Namespace" }}.spark_bank_sso_sessions FROM PUBLIC;
DO $spark_acl$
DECLARE role_name text;
BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') LOOP
  EXECUTE format('REVOKE ALL ON %I.spark_bank_sso_sessions FROM %I','{{ index .Options "Namespace" }}',role_name);
 END LOOP;
END;
$spark_acl$;
