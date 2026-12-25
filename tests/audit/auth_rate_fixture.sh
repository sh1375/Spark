#!/usr/bin/env bash
# Run only against an explicitly marked disposable fixture DB.
set -euo pipefail
[[ $# == 3 || $# == 4 ]] || { echo 'usage: auth_rate_fixture.sh DISPOSABLE_DB_CONTAINER PASSWORD_SHA256 OTP_SHA256' >&2; exit 64; }
c="$1"; mode="${4:-independent}"; [[ "$mode" == independent || "$mode" == legacy ]] || exit 65
[[ "$c" =~ ^spark-asvs-[a-zA-Z0-9_-]+-db$ && "$2" =~ ^[0-9a-f]{64}$ && "$3" =~ ^[0-9a-f]{64}$ ]] || exit 65
[[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.fixture"}}' "$c")" == 1 ]] || { echo 'BLOCKED: fixture label absent'; exit 65; }
[[ "$(docker inspect -f '{{.HostConfig.Privileged}} {{.HostConfig.NetworkMode}}' "$c")" == 'false '* ]] || exit 65
[[ "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$c")" == 0 ]] || exit 65
network="$(docker inspect -f '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$c")"
[[ "$network" == spark-asvs-* && "$(docker network inspect -f '{{.Internal}} {{index .Labels "spark.asvs.fixture"}}' "$network")" == 'true 1' ]] || { echo 'BLOCKED: isolated network not proven'; exit 65; }
# Refuse host or shared mounts and volumes not belonging to this fixture network.
while read -r type volume; do
  [[ -n "$type" ]] || continue
  [[ "$type" == volume && "$volume" == "$network"-* && "$(docker volume inspect -f '{{index .Labels "spark.asvs.fixture"}}' "$volume")" == 1 ]] || { echo 'BLOCKED: shared mount'; exit 65; }
done < <(docker inspect -f '{{range .Mounts}}{{.Type}} {{.Name}}{{println}}{{end}}' "$c")
# DB owner access is only to the fixture. The test verifies production-equivalent
# RPC ACL separately. PostgreSQL sequences are nontransactional: disposable only.
admin=postgres
if [[ "$(docker exec "$c" psql -X -U postgres -d postgres -Atc "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" != t ]]; then admin=supabase_admin; fi
[[ "$(docker exec "$c" psql -X -U "$admin" -d postgres -Atc "SELECT rolsuper FROM pg_roles WHERE rolname=current_user")" == t ]] || exit 65
docker exec -i "$c" psql -X -U "$admin" -d postgres -v ON_ERROR_STOP=1 \
 -v fixture_verified=true -v password_sha="$2" -v otp_sha="$3" -v mode="$mode" < "$(dirname "$0")/auth_rate_fixture.sql"
