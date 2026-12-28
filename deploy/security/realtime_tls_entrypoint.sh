#!/bin/sh
# No privilege, no firewall changes. Refuse native process until the host
# attested this exact pinned network namespace in this boot.
set -eu
fail(){ echo "Realtime TLS namespace is not attested; service remains stopped" >&2; exit 78; }
marker=/spark-realtime-attest/ready
[ -f "$marker" ] && [ ! -L "$marker" ] && [ -r "$marker" ] || fail
boot="$(cat /proc/sys/kernel/random/boot_id)" || fail
ns="$(readlink /proc/self/ns/net)" || fail
expected="$(cat "$marker")" || fail
[ "$expected" = "$boot $ns" ] || fail
exec /bin/sh /docker-entrypoint.sh "$@"
