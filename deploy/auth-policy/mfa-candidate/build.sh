#!/usr/bin/env bash
# Build-only TOTP candidate. Never deploy this image; SMS integration pending.
set -euo pipefail
spark="$(cd -- "$(dirname -- "$0")/../../.." && pwd)"
work="$(mktemp -d)"
git clone --depth 1 --branch v2.200.0 https://github.com/supabase/auth.git "$work/upstream"
python3 -B "$spark/deploy/auth-policy/prepare_upstream.py" "$work/upstream" "$spark"
python3 -B "$spark/deploy/auth-policy/mfa-candidate/prepare_mfa_generation.py" "$work/upstream"
docker build -f "$spark/deploy/auth-policy/mfa-candidate/Dockerfile" \
  --build-arg "BUILD_IMAGE=${BUILD_IMAGE:-golang:1.27.5-alpine3.24}" \
  --build-arg "GOPROXY=${GOPROXY:-https://proxy.golang.org,direct}" \
  --build-arg "RUNTIME_IMAGE=${RUNTIME_IMAGE:-supabase/gotrue:v2.200.0}" \
  -t spark-gotrue:2.200.0-policy2-mfa-candidate "$work/upstream"
docker image inspect --format '{{.Id}}' spark-gotrue:2.200.0-policy2-mfa-candidate
echo "Build only; isolated native test required. Not production deployable."
