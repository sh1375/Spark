-- Candidate gateway context; no raw credential, code, verifier or token stored.
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE private.spark_password_code_gateway_context(
  code_hash text PRIMARY KEY CHECK(length(code_hash)=64),
  state_hash text NOT NULL CHECK(length(state_hash)=64),
  login_method text NOT NULL CHECK(login_method IN ('username','email','phone')),
  target_user_id uuid NULL,
  identifier_hash text NOT NULL CHECK(length(identifier_hash)=64),
  ip_hash text NOT NULL CHECK(length(ip_hash)=64),
  expires_at timestamptz NOT NULL
);
CREATE INDEX spark_password_code_gateway_context_expiry_idx ON private.spark_password_code_gateway_context(expires_at);
REVOKE ALL ON private.spark_password_code_gateway_context FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.spark_password_code_gateway_context ENABLE ROW LEVEL SECURITY;
-- The existing password gateway's trusted database connection owns this table.
-- No public or service_role policy is added.
