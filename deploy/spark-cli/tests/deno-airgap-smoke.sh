#!/usr/bin/env bash
set -Eeuo pipefail
CLI="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$(cd "$CLI/../.." && pwd)"
work="$(mktemp -d)"
cid=""
cleanup() {
  if [[ -n "$cid" ]]; then docker rm -f "$cid" >/dev/null 2>&1 || true; fi
  # The isolated runtime creates root-owned cache files on the bind mount.
  if [[ $(id -u) == 0 ]]; then rm -rf -- "$work"; else sudo -n rm -rf -- "$work"; fi
}
trap cleanup EXIT
info() { printf "%s\n" "$*"; }
fail() { printf "%s\n" "$*" >&2; }
# Provide the hooks captured by the library; this test calls only its cache builder.
airgap_build_npm_payload() { :; }
airgap_validate_checksum_manifest() { :; }
airgap_validate_bundle_dir() { :; }
install_step_7() { :; }
install_step_10() { :; }
source "$CLI/lib/airgap-edge-functions-runtime-fix.sh"
if [[ $# -eq 2 ]]; then
  source_dir="$(realpath "$1")"
  runtime_image="$2"
elif [[ $# -eq 0 ]]; then
  ref="$(awk '$1=="release:" && $2 ~ /^self-hosted\// {print $2; exit}' "$CLI/config/environments/example.production.yaml")"
  [[ "$ref" =~ ^self-hosted/v[0-9]+\.[0-9]+\.[0-9]+$ ]]
  git clone --depth 1 --filter=blob:none --sparse --branch "$ref" https://github.com/supabase/supabase.git "$work/upstream"
  git -C "$work/upstream" sparse-checkout set docker
  runtime_image="$(_airgap_edge_runtime_image_from_compose "$work/upstream/docker/docker-compose.yml")"
  source_dir="$work/functions"
  mkdir -p "$source_dir"
  cp -a "$ROOT/supabase/functions/." "$source_dir/"
  if [[ -f "$work/upstream/docker/volumes/functions/deno.jsonc" ]]; then
    cp "$work/upstream/docker/volumes/functions/deno.jsonc" "$source_dir/deno.jsonc"
  else
    _airgap_edge_default_import_map >"$source_dir/deno.jsonc"
  fi
  mkdir -p "$source_dir/main"
  cp "$CLI/edge-main/index.ts" "$source_dir/main/index.ts"
else
  echo "Usage: $0 [prepared-functions-directory edge-runtime-image]" >&2; exit 2
fi
[[ -n "$runtime_image" && -f "$source_dir/deno.jsonc" && -f "$source_dir/main/index.ts" ]]
docker pull --platform linux/amd64 "$runtime_image"
runtime_id="$(docker image inspect --format '{{.Id}}' "$runtime_image")"
version="$(docker run --rm --pull=never --network none --platform linux/amd64 --entrypoint edge-runtime "$runtime_id" --version | awk '$1=="deno" {print $2; exit}')"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
deno_image="denoland/deno:$version"
docker pull --platform linux/amd64 "$deno_image"
builder_id="$(docker image inspect --format '{{.Id}}' "$deno_image")"
actual="$(docker run --rm --pull=never --network none --platform linux/amd64 --entrypoint deno "$builder_id" --version | awk '$1=="deno" {print $2; exit}')"
[[ "$actual" == "$version" ]]
_airgap_edge_cache_dependencies "$source_dir" "$work/cache" "$builder_id"
# A missing npm dependency must not pass the offline check.
mkdir -p "$work/empty" "$work/negative"
printf 'import "npm:is-number@7.0.0";\n' >"$work/negative/index.ts"
if docker run --rm --pull=never --network none -e DENO_DIR=/root/.cache/deno -v "$work/empty:/root/.cache/deno" -v "$work/negative:/test:ro" --entrypoint deno "$builder_id" cache --no-lock --no-check /test/index.ts >"$work/negative.log" 2>&1; then
  fail "An uncached dependency unexpectedly resolved without network."; exit 1
fi
# Cold-start an actual application worker, with no external network or credentials.
cid="$(docker run --rm -d --pull=never --network none -e DENO_DIR=/root/.cache/deno -v "$source_dir:/home/deno/functions:ro" -v "$work/cache:/root/.cache/deno" --entrypoint edge-runtime "$runtime_id" start --main-service /home/deno/functions/main)"
pid="$(docker inspect --format '{{.State.Pid}}' "$cid")"
ns=(nsenter -t "$pid" -n)
if [[ $(id -u) != 0 ]]; then ns=(sudo "${ns[@]}"); fi
code=""
for attempt in {1..15}; do
  code="$("${ns[@]}" curl -sS --max-time 10 -o "$work/body" -w '%{http_code}' http://127.0.0.1:9000/auth-health-check || true)"
  [[ "$code" != 000 && -n "$code" ]] && break
  sleep 1
done
if [[ "$code" != 403 ]] || ! grep -Fq MFA_STEP_UP_REQUIRED "$work/body"; then
  docker logs "$cid" >&2 || true
  fail "Offline cold-start expected HTTP 403 MFA_STEP_UP_REQUIRED, got $code"; exit 1
fi
# The installer readiness probe uses the prefixed route and OPTIONS.
code="$("${ns[@]}" curl -sS --max-time 10 -o "$work/preflight" -w '%{http_code}' -X OPTIONS http://127.0.0.1:9000/functions/v1/auth-health-check)"
[[ "$code" == 204 && ! -s "$work/preflight" ]] || {
  fail "Offline cold-start expected HTTP 204 with no body for preflight, got $code"; exit 1
}
info "PASS: exact Deno $version; offline dependency proof; real Edge Worker verified on direct and prefixed routes."
