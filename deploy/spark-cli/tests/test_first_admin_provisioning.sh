#!/usr/bin/env bash
# Integration contract; run only on a disposable self-hosted Supabase test server.
# No application data is copied into the isolated test database.
set -Eeuo pipefail
test "${SPARK_BOOTSTRAP_TEST_ISOLATED:-}" = YES
base="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
sql="$base/security/first-admin-provisioning.sql"
test -f "$sql"
container=supabase-db
db="spark_bootstrap_test_$(date +%s)_$$"
created=0
cleanup() {
  if [[ "$created" = 1 ]]; then
    docker exec "$container" dropdb -U postgres --if-exists "$db"
  fi
}
trap cleanup EXIT
docker exec "$container" createdb -U postgres -T template0 "$db"
created=1
psql_test() {
  docker exec -i "$container" psql -X -U postgres -d "$db" -v ON_ERROR_STOP=1 "$@"
}
psql_test <<'SQL'
CREATE SCHEMA private;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
CREATE FUNCTION public.sanitize_audit_metadata(jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS 'SELECT $1';
CREATE TABLE public.profiles (
  user_id uuid PRIMARY KEY, username text NOT NULL, is_active boolean,
  account_status text NOT NULL, is_admin boolean,
  is_security_admin boolean NOT NULL DEFAULT false, security_role_version bigint NOT NULL DEFAULT 0
);
CREATE TABLE auth.mfa_factors (user_id uuid NOT NULL, factor_type text NOT NULL, status text NOT NULL);
CREATE TABLE public.security_admin_role_history (
  target_user_id uuid NOT NULL, actor_user_id uuid, old_value boolean, new_value boolean,
  old_version bigint, new_version bigint, session_id uuid, request_id uuid, change_reason text
);
CREATE TABLE public.security_audit_events (
  actor_user_id uuid, target_user_id uuid, event_type text NOT NULL, event_category text NOT NULL,
  severity text NOT NULL, session_id uuid, request_id uuid, result text,
  before_state jsonb, after_state jsonb, metadata jsonb NOT NULL
);
INSERT INTO public.profiles VALUES
 ('00000000-0000-4000-8000-000000000001','fixture_candidate',true,'ACTIVE',false,false,0),
 ('00000000-0000-4000-8000-000000000002','fixture_other',true,'ACTIVE',false,false,0);
INSERT INTO auth.mfa_factors VALUES ('00000000-0000-4000-8000-000000000001','totp','verified');
SQL
candidate=00000000-0000-4000-8000-000000000001
other=00000000-0000-4000-8000-000000000002
invoke() {
  psql_test -v target_user_id="$1" -v target_username="$2" \
    -v change_reason='Synthetic deployment integration test' <"$sql"
}
expect_failure() {
  if invoke "$1" "$2"; then
    echo 'Unexpected success' >&2
    exit 1
  fi
}
expect_failure "$other" fixture_other
expect_failure "$candidate" wrong_identity
psql_test -c "UPDATE public.profiles SET is_admin=true WHERE user_id='$other'"
expect_failure "$candidate" fixture_candidate
psql_test -c "UPDATE public.profiles SET is_admin=false WHERE user_id='$other'"
psql_test -c "INSERT INTO public.security_admin_role_history(target_user_id) VALUES ('$other')"
expect_failure "$candidate" fixture_candidate
psql_test -c "DELETE FROM public.security_admin_role_history"
psql_test -c "ALTER TABLE public.security_audit_events ADD CONSTRAINT fixture_force_audit_failure CHECK (false)"
expect_failure "$candidate" fixture_candidate
[[ "$(psql_test -qAt -c "SELECT count(*) FROM public.profiles WHERE is_admin OR is_security_admin")" = 0 ]]
[[ "$(psql_test -qAt -c "SELECT count(*) FROM public.security_admin_role_history")" = 0 ]]
[[ "$(psql_test -qAt -c "SELECT to_regclass('private.spark_initial_admin_install') IS NULL")" = t ]]
psql_test -c "ALTER TABLE public.security_audit_events DROP CONSTRAINT fixture_force_audit_failure"
invoke "$candidate" fixture_candidate
[[ "$(psql_test -qAt -c "SELECT count(*) FROM public.profiles WHERE user_id='$candidate' AND is_admin AND is_security_admin AND security_role_version=1")" = 1 ]]
[[ "$(psql_test -qAt -c "SELECT count(*) FROM public.security_admin_role_history WHERE target_user_id='$candidate'")" = 1 ]]
[[ "$(psql_test -qAt -c "SELECT count(*) FROM public.security_audit_events WHERE target_user_id='$candidate' AND result='success'")" = 1 ]]
[[ "$(psql_test -qAt -c "SELECT count(*) FROM private.spark_initial_admin_install")" = 1 ]]
expect_failure "$candidate" fixture_candidate
# In the disposable fixture only, remove all role flags and histories to
# prove the independent marker still prevents another first installation.
psql_test -c "UPDATE public.profiles SET is_admin=false,is_security_admin=false; DELETE FROM public.security_admin_role_history; DELETE FROM public.security_audit_events"
expect_failure "$candidate" fixture_candidate
[[ "$(psql_test -qAt -c "SELECT count(*) FROM private.spark_initial_admin_install")" = 1 ]]
echo 'PASS: isolated bootstrap integration contract'
