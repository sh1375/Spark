#!/usr/bin/env bash
# Explicitly disposable internal Docker network only, no production service names/keys.
set -euo pipefail
[[ $# == 1 && -n "$TEST_SERVICE" ]] || { echo "Usage: export TEST_SERVICE from disposable fixture; $0 FIXTURE_NETWORK"; exit 64; }
net="$1"
[[ "$(docker network inspect -f '{{.Internal}}' "$net")" == true ]] || { echo "REFUSED: expected isolated internal network"; exit 65; }
[[ "$(docker network inspect -f '{{index .Labels "spark.asvs.fixture"}}' "$net")" == 1 ]] || { echo "REFUSED: expected fixture network label"; exit 65; }
root="$(cd "$(dirname "$0")" && pwd)"
docker run --rm --pull=never -i --network "$net" -e TEST_SERVICE --entrypoint python3 spark-scanner-local:v3 -B - < "$root/sms_exchange_probe.py"
