#!/usr/bin/env bash
# Run only against an explicitly prepared disposable full Supabase fixture.
# No production target, credentials or bind-mount writes. Internal-only network.
set -euo pipefail
[[ $# == 4 || $# == 5 ]] || { echo "Usage: bash $0 spark-asvs-attachment-NET GATEWAY_ALIAS RUNNER_IMAGE FIXTURE_JSON"; exit 64; }
net="$1"; gateway="$2"; image="$3"; fixture="$4"; mode="${5:-legacy}"
[[ "$mode" == legacy || "$mode" == business-unavailable || "$mode" == business-clean ]] || exit 65
[[ "$net" =~ ^spark-asvs-attachment-[a-z0-9-]+$ && "$gateway" =~ ^[a-zA-Z0-9-]+$ && -f "$fixture" ]] || exit 64
docker image inspect "$image" >/dev/null
# Require explicit network label and no outside connectivity.
[[ "$(docker network inspect -f '{{.Internal}} {{index .Labels "spark.asvs.fixture"}}' "$net")" == "true 1" ]] || { echo "ISOLATION_REQUIRED"; exit 65; }
# Docker's Go template appends a newline after the range; do not treat that
# blank line as a container ID. Inspect must itself succeed (not a silent
# process-substitution failure), and every nonblank result must be a full ID.
inventory="$(docker network inspect -f '{{range $id,$v := .Containers}}{{$id}}{{println}}{{end}}' "$net")"
mapfile -t ids < <(printf '%s\n' "$inventory" | sed '/^[[:space:]]*$/d')
(( ${#ids[@]} > 0 )) || exit 65
for id in "${ids[@]}"; do
  [[ "$id" =~ ^[0-9a-f]{64}$ ]] || { echo INVALID_FIXTURE_CONTAINER_INVENTORY; exit 65; }
  [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.fixture"}}' "$id")" == 1 ]] || exit 65
  [[ "$(docker inspect -f '{{.Name}}' "$id")" == "/$net-"* ]] || exit 65
  [[ "$(docker inspect -f '{{len .NetworkSettings.Networks}}' "$id")" == 1 ]] || exit 65
  [[ "$(docker inspect -f '{{len .HostConfig.PortBindings}}' "$id")" == 0 ]] || exit 65
  [[ "$(docker inspect -f '{{.HostConfig.Privileged}}' "$id")" == false ]] || exit 65
  # Prohibit host-writable bind mounts and unrelated persistent named volumes.
  while IFS='|' read -r type name rw; do
    [[ -z "$type" ]] && continue
    if [[ "$type" == bind && "$rw" == true ]]; then exit 65; fi
    if [[ "$type" == volume && ! "$name" =~ ^spark-asvs-attachment- ]]; then exit 65; fi
  done < <(docker inspect -f '{{range .Mounts}}{{.Type}}|{{.Name}}|{{.RW}}{{println}}{{end}}' "$id")
done
# Feed code+fixture on stdin; tokens are never command-line arguments or logs.
code="$(dirname "$0")/attachment_native.py"
[[ "$mode" == legacy ]] || code="$(dirname "$0")/business_attachment_native.py"
python3 - "$fixture" "$code" "$mode" <<'PY' | docker run --rm -i --network "$net" --cap-drop ALL --security-opt no-new-privileges --read-only --memory 256m --entrypoint python3 "$image" -B - "$gateway"
import json,sys
fixture=json.load(open(sys.argv[1]))
code=open(sys.argv[2]).read()
fixture["business_mode"]=sys.argv[3]
print("FIXTURE = "+repr(fixture))
print(code)
PY
