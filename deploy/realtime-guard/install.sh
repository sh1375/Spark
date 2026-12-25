#!/usr/bin/env bash
# Explicit administrator cutover. No network downloads; never permit direct Realtime fallback.
set -euo pipefail
umask 077
[[ $EUID == 0 && $# -ge 3 ]] || { echo "Usage (root): $0 LOCAL_DENO_IMAGE HTTPS_ORIGIN /etc/nginx/site [more sites]"; exit 64; }
image="$(docker image inspect -f '{{.Id}}' "$1")"
[[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]] || exit 65
origin="$2"; shift 2
source="$(cd "$(dirname "$0")" && pwd)"
env=/etc/spark/realtime-guard.env
name=spark-realtime-guard
mkdir -p -m 755 /opt/spark-realtime-guard/releases
mkdir -p -m 700 /etc/spark
envtmp="$(mktemp /etc/spark/.realtime-guard.XXXXXX)"
trap 'rm -f -- "$envtmp"' EXIT
# Parse only public ANON_KEY (do not source .env or print any key).
python3 - "$origin" "$envtmp" <<'PY'
import os,re,sys
from urllib.parse import urlsplit
origin,out=sys.argv[1:]
u=urlsplit(origin)
if u.scheme!="https" or not u.hostname or u.username or u.password or u.path or u.query or u.fragment or any(x.isspace() for x in origin):
    raise SystemExit("REFUSED: expected exact HTTPS browser origin")
values=[]
with open("/opt/spark-supabase/.env",encoding="utf-8") as f:
    for line in f:
        m=re.fullmatch(r"ANON_KEY\s*=\s*([^\r\n]+)\s*",line.strip())
        if m: values.append(m.group(1).strip().strip('"').strip("'"))
if len(values)!=1 or not re.fullmatch(r"[A-Za-z0-9._-]{20,16384}",values[0]):
    raise SystemExit("REFUSED: expected exactly one valid public ANON_KEY")
with open(out,"w",encoding="utf-8") as f:
    f.write("SPARK_RT_ANON_KEY="+values[0]+"\nSPARK_RT_ORIGINS="+origin+"\nSPARK_RT_BIND_HOST=127.0.0.1\nSPARK_RT_PORT=8098\n")
os.chmod(out,0o600)
PY
python3 -B "$source/test_route.py"
# Direct native gateway/listener must not be externally published.
if ss -H -ltn | awk '$4 ~ /:(4000|8000|8098)$/ && $4 !~ /^127\.0\.0\.1:/ && $4 !~ /^\[::1\]:/ { bad=1 } END { exit bad?0:1 }'; then
 echo "REFUSED: nonloopback native or guard listener"; exit 66
fi
docker run --rm --pull=never --network none -v "$source:/guard:ro" --entrypoint deno "$image" check --no-remote /guard/server.ts /guard/gate_test.ts
docker run --rm --pull=never --network none -v "$source:/guard:ro" --entrypoint deno "$image" test --no-remote /guard/gate_test.ts
hash="$(sha256sum "$source/server.ts" "$source/gate.ts" | awk '{print $1}' | sha256sum | awk '{print $1}')"
release="/opt/spark-realtime-guard/releases/$hash"
install -d -m 755 "$release"
install -m 444 "$source/server.ts" "$source/gate.ts" "$release/"
install -m 555 "$source/route.py" /opt/spark-realtime-guard/route.py
backup="/etc/spark/realtime-guard-backup-$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -m 700 "$backup"
if [[ -f "$env" ]]; then cp -a "$env" "$backup/env"; fi
# Retain previous *guard* container, never restore direct routing after cutover.
old=""
if docker container inspect "$name" >/dev/null 2>&1; then
 old="$name-previous-$$"
 docker stop -t 10 "$name" >/dev/null
 docker rename "$name" "$old"
fi
mv -f -- "$envtmp" "$env"; chmod 600 "$env"
start_guard() {
 docker run -d --pull=never --name "$name" --restart unless-stopped --network host \
  --user 65532:65532 --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=16m \
  --cap-drop ALL --security-opt no-new-privileges --memory 512m --pids-limit 128 \
  --env-file "$env" -e DENO_DIR=/tmp/deno -v "$release:/guard:ro" --entrypoint deno "$image" \
  run --no-remote --allow-env=SPARK_RT_ANON_KEY,SPARK_RT_AUTH_URL,SPARK_RT_WEBSOCKET_UPSTREAM,SPARK_RT_BROADCAST_UPSTREAM,SPARK_RT_ORIGINS,SPARK_RT_BIND_HOST,SPARK_RT_PORT --allow-net=127.0.0.1:8000,127.0.0.1:8098 /guard/server.ts >/dev/null
}
restore_guard() {
 docker rm -f "$name" >/dev/null 2>&1 || true
 if [[ -n "$old" ]]; then
   docker rename "$old" "$name"; docker start "$name" >/dev/null
   if [[ -f "$backup/env" ]]; then cp -a "$backup/env" "$env"; fi
 fi
}
health() {
 for i in $(seq 1 30); do
   if [[ "$(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8098/does-not-exist 2>/dev/null || true)" == 404 ]]; then return 0; fi
   sleep 1
 done
 return 1
}
if ! start_guard || ! health; then restore_guard; echo "REFUSED: guard failed readiness"; exit 67; fi
rpc="$(python3 - "$env" <<'PY'
import sys,urllib.request,urllib.error
with open(sys.argv[1]) as f: public_key=next(x.split("=",1)[1].strip() for x in f if x.startswith("SPARK_RT_ANON_KEY="))
r=urllib.request.Request("http://127.0.0.1:8000/rest/v1/rpc/spark_realtime_authorize_v1",b"{}",headers={"apikey":public_key,"Authorization":"Bearer "+public_key,"Content-Type":"application/json"})
try:
 with urllib.request.urlopen(r,timeout=5) as x: print(x.status)
except urllib.error.HTTPError as e: print(e.code)
PY
)"
[[ "$rpc" == 401 || "$rpc" == 403 ]] || { restore_guard; echo "REFUSED: guarded RPC catalog not verified"; exit 68; }
restore_sites() {
 for p in "$backup"/nginx/*.path; do
   [[ -f "$p" ]] || continue
   target="$(cat "$p")"
   previous="$(dirname "$p")/$(basename "$p" .path)"
   [[ "$target" == /etc/nginx/* && -f "$previous" ]] || exit 69
   cp -a -- "$previous" "$target"
 done
}
if ! python3 "$source/route.py" --backup "$backup/nginx" "$@" || ! python3 "$source/route.py" --check; then
 restore_sites; restore_guard; echo "REFUSED: route validation failed before cutover"; exit 69
fi
# Graceful reload preserves existing unguarded WS on retiring workers; restart
# once to terminate them. If restart fails, leave guarded routes (no direct fallback).
if compgen -G "$backup/nginx/*.path" >/dev/null; then
 if ! systemctl restart nginx; then echo "FAILED: Nginx restart; guarded config retained, repair before serving"; exit 70; fi
fi
python3 "$source/route.py" --check
health
echo "REALTIME_GUARD_CUTOVER_OK"
echo "Backup directory: $backup"
[[ -z "$old" ]] || printf 'Prior guard container retained (stopped): %s\n' "$old"
