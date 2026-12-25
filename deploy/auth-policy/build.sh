#!/usr/bin/env bash
# Build only; does not alter running Auth or DB. Use approved Docker registry.
set -euo pipefail
spark="$(cd -- "$(dirname -- "$0")/../.." && pwd)"
work="$(mktemp -d)"
git clone --depth 1 --branch v2.200.0 https://github.com/supabase/auth.git "$work/upstream"
python3 -B "$spark/deploy/auth-policy/prepare_upstream.py" "$work/upstream" "$spark"
docker build -f "$spark/deploy/auth-policy/Dockerfile" \
  --build-arg "BUILD_IMAGE=${BUILD_IMAGE:-golang:1.27.5-alpine3.24}" \
  --build-arg "GOPROXY=${GOPROXY:-https://proxy.golang.org,direct}" \
  --build-arg "RUNTIME_IMAGE=${RUNTIME_IMAGE:-supabase/gotrue:v2.200.0}" \
  -t spark-gotrue:2.200.0-policy1 "$work/upstream"
docker image inspect --format '{{.Id}}' spark-gotrue:2.200.0-policy1
echo "Build only; isolated API acceptance required before change to production."
