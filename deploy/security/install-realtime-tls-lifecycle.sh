#!/usr/bin/env bash
# Prepare the root-owned service; activation remains a coordinated rollout.
set -euo pipefail
umask 077
[[ ${EUID} -eq 0 ]] || { echo "Run on the authorized host as root." >&2; exit 1; }
[[ ${1:-} == --prepare && $# -eq 1 ]] || { echo "Usage: $0 --prepare" >&2; exit 1; }
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
target=/usr/local/lib/spark-realtime-tls
unit=/etc/systemd/system/spark-realtime-tls.service
files=(realtime_tls_startup.py realtime_tls_attest.py realtime_tls_preflight.py)
for name in "${files[@]}" spark-realtime-tls.service; do
  [[ -f "$here/$name" && ! -L "$here/$name" ]] || exit 1
done
# No automatic replacement of a previously approved lifecycle.
if [[ -e "$target" || -L "$target" ]]; then
  [[ -d "$target" && ! -L "$target" ]] || exit 1
  for name in "${files[@]}"; do
    [[ -f "$target/$name" && ! -L "$target/$name" ]] &&
      cmp -s "$here/$name" "$target/$name" || {
        echo "Existing reviewed lifecycle differs; coordinated upgrade required." >&2; exit 1;
      }
  done
fi
if [[ -e "$unit" || -L "$unit" ]]; then
  [[ -f "$unit" && ! -L "$unit" ]] && cmp -s "$here/spark-realtime-tls.service" "$unit" || {
    echo "Existing service differs; coordinated upgrade required." >&2; exit 1;
  }
fi
if [[ ! -d "$target" ]]; then
  install -d -o root -g root -m 0755 "$target"
  for name in "${files[@]}"; do
    install -o root -g root -m 0644 "$here/$name" "$target/$name"
  done
fi
if [[ ! -f "$unit" ]]; then
  install -o root -g root -m 0644 "$here/spark-realtime-tls.service" "$unit"
fi
systemctl daemon-reload
echo "Realtime TLS lifecycle prepared; no service enabled or started."
