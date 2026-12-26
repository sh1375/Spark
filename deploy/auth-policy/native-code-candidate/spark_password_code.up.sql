-- Candidate only. Tested in a disposable Auth database before any rollout.
CREATE TABLE {{ index .Options "Namespace" }}.spark_password_codes (
 code_hash text PRIMARY KEY CHECK (length(code_hash)=64),
 user_id uuid NOT NULL REFERENCES {{ index .Options "Namespace" }}.users(id) ON DELETE CASCADE,
 provider text NOT NULL CHECK(provider IN ('email','phone')),
 client_id text NOT NULL,
 redirect_uri text NOT NULL,
 state_hash text NOT NULL CHECK(length(state_hash)=64),
 challenge text NOT NULL CHECK(length(challenge)=43),
 password_generation text NOT NULL CHECK(length(password_generation)=64),
 user_updated_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz NULL,
 session_id uuid NULL,
 CHECK ((consumed_at IS NULL)=(session_id IS NULL))
);
CREATE INDEX spark_password_codes_expiry_idx ON {{ index .Options "Namespace" }}.spark_password_codes(expires_at);
REVOKE ALL ON {{ index .Options "Namespace" }}.spark_password_codes FROM PUBLIC;
DO $spark_acl$
DECLARE role_name text;
BEGIN
 FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
 LOOP
  EXECUTE format('REVOKE ALL ON %I.spark_password_codes FROM %I','{{ index .Options "Namespace" }}',role_name);
 END LOOP;
END;
$spark_acl$;
ALTER TABLE {{ index .Options "Namespace" }}.spark_password_codes ENABLE ROW LEVEL SECURITY;
-- Auth database owner performs code issuance and redemption; no public policy.
