#!/usr/bin/env bash
# Build-only TOTP+SMS candidate. Native and schema-backed tests required; never deploy.
set -euo pipefail
spark="$(cd -- "$(dirname -- "$0")/../../.." && pwd)"
work="$(mktemp -d)"
git clone --depth 1 --branch v2.198.0 https://github.com/supabase/auth.git "$work/upstream"
python3 -B "$spark/deploy/auth-policy/prepare_upstream.py" "$work/upstream" "$spark"
python3 -B "$spark/deploy/auth-policy/mfa-candidate/prepare_mfa_generation.py" "$work/upstream"
python3 -B "$spark/deploy/auth-policy/mfa-candidate/prepare_sms_exchange.py" "$work/upstream"
docker build -f "$spark/deploy/auth-policy/mfa-candidate/Dockerfile.sms" \
  --build-arg "BUILD_IMAGE=${BUILD_IMAGE:-golang:1.27.4-alpine3.23}" \
  --build-arg "GOPROXY=${GOPROXY:-https://proxy.golang.org,direct}" \
  --build-arg "RUNTIME_IMAGE=${RUNTIME_IMAGE:-supabase/gotrue:v2.198.0}" \
  -t spark-gotrue:2.198.0-policy3-mfa-exchange-candidate "$work/upstream"
docker image inspect --format '{{.Id}}' spark-gotrue:2.198.0-policy3-mfa-exchange-candidate
echo "Build only; isolated native test required. Not production deployable."
