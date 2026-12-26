#!/usr/bin/env bash
# Read-only source dependency check. No DB access. Missing historical definitions
# are blockers; do not make SQL functions returning a fabricated success value.
set -euo pipefail
spark="$(cd -- "$(dirname -- "$0")/../../.." && pwd)"
cd "$spark"
missing=0
for f in get_phone_auth_config get_public_auth_config get_public_login_methods consume_password_login_rate_limit_v1 resolve_phone_password_login_v1 record_auth_failure authorize_password_gateway_session_v1 register_session_security_state_v2 record_session_connection_service_v1 record_my_login_connection_v1; do
  paths="$(git grep -il -E "CREATE( OR REPLACE)? FUNCTION[[:space:]]+((public|private)\\.)?$f[[:space:]]*\\(" -- '*.sql' || true)"
  if [[ -z "$paths" ]]; then printf '%s: MISSING TRACKED DEFINITION\n' "$f"; missing=$((missing+1)); else printf '%s:\n%s\n' "$f" "$paths"; fi
done
printf 'Missing tracked definitions: %s\n' "$missing"
[[ "$missing" == 0 ]]
