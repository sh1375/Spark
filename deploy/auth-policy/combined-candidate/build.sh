#!/usr/bin/env bash
# Isolated build only; never run on production.
set -euo pipefail
spark="$(cd -- "$(dirname -- "$0")/../../.." && pwd)"
revision="$(git -C "$spark" rev-parse HEAD)"
[[ -z "$(git -C "$spark" status --porcelain --untracked-files=normal)" ]] || { echo "Clean candidate checkout required"; exit 1; }
image="spark-gotrue:2.200.0-combined-${revision:0:12}"
docker image inspect "$image" >/dev/null 2>&1 && { echo "Refusing to overwrite candidate tag: $image"; exit 1; }
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
git clone --depth 1 --branch v2.200.0 https://github.com/supabase/auth.git "$work/upstream"
[[ "$(git -C "$work/upstream" rev-parse HEAD)" == 2732acc2ae3ded09b71f5964decc631b8a2fe6bb ]]
auth="$spark/deploy/auth-policy"
python3 -B "$auth/prepare_upstream.py" "$work/upstream" "$spark"
python3 -B "$auth/mfa-candidate/prepare_mfa_generation.py" "$work/upstream"
python3 -B "$auth/mfa-candidate/prepare_sms_exchange.py" "$work/upstream"
python3 -B "$auth/mfa-candidate/prepare_password_reauth.py" "$work/upstream"
python3 -B "$auth/native-code-candidate/prepare_native_password_code.py" "$work/upstream"
python3 -B "$auth/bank-sso/prepare.py" "$work/upstream"
docker build -f "$auth/combined-candidate/Dockerfile" \
  --build-arg "BUILD_IMAGE=${BUILD_IMAGE:-golang:1.27.5-alpine3.24}" \
  --build-arg "GOPROXY=${GOPROXY:-https://proxy.golang.org,direct}" \
  --build-arg "RUNTIME_IMAGE=${RUNTIME_IMAGE:-supabase/gotrue:v2.200.0}" \
  --label "org.opencontainers.image.revision=$revision" \
  -t "$image" "$work/upstream"
printf 'CANDIDATE_IMAGE=%s\nCANDIDATE_ID=%s\n' "$image" "$(docker image inspect --format '{{.Id}}' "$image")"
echo "Build only; isolated native and full app tests required. Not production deployable."
