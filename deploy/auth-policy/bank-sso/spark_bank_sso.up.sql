-- SSO state stays in the Auth database; no public REST grants.
CREATE TABLE IF NOT EXISTS {{ index .Options "Namespace" }}.spark_bank_sso_config (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 issuer text NOT NULL, client_id text NOT NULL, secret_cipher text NOT NULL,
 enabled boolean NOT NULL DEFAULT false, generation uuid NOT NULL DEFAULT gen_random_uuid()
);
CREATE TABLE IF NOT EXISTS {{ index .Options "Namespace" }}.spark_bank_sso_links (
 issuer text NOT NULL, client_id text NOT NULL, subject_hash text NOT NULL CHECK(subject_hash ~ '^[0-9a-f]{64}$'),
 user_id uuid NOT NULL REFERENCES {{ index .Options "Namespace" }}.users(id) ON DELETE CASCADE,
 PRIMARY KEY(issuer,client_id,subject_hash), UNIQUE(issuer,client_id,user_id)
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
