#!/usr/bin/env bash
# Build only; deliberately no docker compose, restart, import or deployment.
set -euo pipefail
dir="$(cd -- "$(dirname -- "$0")" && pwd)"
: "${BUILD_IMAGE:?Set BUILD_IMAGE to the verified official golang image digest}"
: "${RUNTIME_IMAGE:?Set RUNTIME_IMAGE to the exact verified PostgreSQL image digest}"
: "${OUTPUT_IMAGE:?Set OUTPUT_IMAGE to a new local candidate tag}"
[[ "$BUILD_IMAGE" =~ ^(docker\.io/)?(library/)?golang(:1\.27\.5-alpine3\.24)?@sha256:[0-9a-f]{64}$ ]] || { echo "Invalid Go builder reference" >&2; exit 1; }
[[ "$RUNTIME_IMAGE" =~ ^(docker\.io/)?supabase/postgres(:17\.6\.1\.136)?@sha256:f371b5f3f2ac0a05703f33d6e6134515fb2498cab708fb948a0aeb7481467c00$ ]] || { echo "Invalid PostgreSQL base reference" >&2; exit 1; }
[[ "$OUTPUT_IMAGE" =~ ^spark-postgres:17\.6\.1\.136-sec[a-zA-Z0-9._-]+$ ]] || { echo "Output must use a new spark-postgres candidate tag" >&2; exit 1; }
if docker image inspect "$OUTPUT_IMAGE" >/dev/null 2>&1; then
    echo "Output candidate tag already exists; choose a fresh one" >&2
    exit 1
fi
docker pull --platform linux/amd64 "$BUILD_IMAGE"
docker pull --platform linux/amd64 "$RUNTIME_IMAGE"
base_user="$(docker image inspect --format '{{.Config.User}}' "$RUNTIME_IMAGE")"
[[ -z "$base_user" || "$base_user" == root || "$base_user" == 0 ]] || { echo "Unexpected base image USER; stop for review" >&2; exit 1; }
docker build --platform linux/amd64 --file "$dir/Dockerfile" \
    --build-arg "BUILD_IMAGE=$BUILD_IMAGE" --build-arg "RUNTIME_IMAGE=$RUNTIME_IMAGE" \
    --tag "$OUTPUT_IMAGE" "$dir"
docker image inspect --format '{{.Id}}' "$OUTPUT_IMAGE"
echo 'Build only; require image scan and isolated DB startup/compatibility acceptance before production.'
