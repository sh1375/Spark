#!/usr/bin/env bash
# Run only on a disposable Test Docker host, from the repository root.
set -euo pipefail
if ! command -v docker >/dev/null || ! docker compose version >/dev/null || ! docker info >/dev/null; then
  echo 'BLOCKED: local Docker and Compose required' >&2
  exit 77
fi
[[ $EUID == 0 && $# == 2 ]] || { echo 'Run as root with local image and CVD directory' >&2; exit 64; }
export SCAN_IMAGE="$1" SCAN_HOST=spark-scan-1
docker image inspect "$SCAN_IMAGE" >/dev/null
SCAN_DIR=$(mktemp -d)
export SCAN_DIR
compose=(docker compose -p "sparkcheck${SCAN_DIR##*.}" -f deploy/document-scanner/compose.yaml)
# Compose project names must be lowercase.
compose[3]=${compose[3],,}
cleanup() {
  "${compose[@]}" down --timeout 5
  rm -rf -- "$SCAN_DIR"
}
trap cleanup EXIT
mkdir "$SCAN_DIR/db"
cp -- "$2"/{main,daily,bytecode}.cvd "$SCAN_DIR/db/"
chmod 644 "$SCAN_DIR"/db/*.cvd
chmod 755 "$SCAN_DIR/db"
install -d -o 65532 -g 65532 -m 700 "$SCAN_DIR/ipc"
PYTHONPATH=deploy/document-scanner python3 -B -c 'from manager import issue,Path,os; issue(Path(os.environ["SCAN_DIR"]), "spark-scan-1")'
echo zip > "$SCAN_DIR/tls/enabled"
chmod 444 "$SCAN_DIR/tls/enabled"
echo 'sample' > "$SCAN_DIR/note.txt"
(cd "$SCAN_DIR" && zip -q -P synthetic sample.zip note.txt)
# Test the sandbox in a separate, identically constrained container.
"${compose[@]}" run --rm --no-deps -T --pull never --entrypoint python3 worker -B -c '
import signal, subprocess, sys, worker
def child(code, limit):
    return worker.isolated([sys.executable,"-I","-c",code],b"",limit)[0]
if child("while True: pass",25) != -signal.SIGKILL:
    raise SystemExit("CPU limit failed")
try:
    child("import time; time.sleep(20)",1)
except subprocess.TimeoutExpired:
    print("PASS: CPU exhaustion and wall timeout")
else:
    raise SystemExit("wall limit failed")
'
# Worker startup runs the same acceptance() as --test, before connecting.
"${compose[@]}" up -d --pull never --wait --wait-timeout 450
"${compose[@]}" logs worker | grep -F 'Containment, CVD verification, clean sample and EICAR passed'
"${compose[@]}" exec -T scanner python3 -B -c '
import hashlib,http.client,json,ssl,sys
if sys.version_info[:2] != (3,13):
    raise SystemExit("Expected Python 3.13")
data=sys.stdin.buffer.read()
ctx=ssl.create_default_context(cafile="/etc/spark-scan/ca.crt")
if not ctx.verify_flags & ssl.VERIFY_X509_STRICT:
    raise SystemExit("Strict TLS required")
c=http.client.HTTPSConnection("127.0.0.1",9443,context=ctx,timeout=5)
c.request("GET","/availability")
r=c.getresponse()
if r.status!=200 or json.load(r)!=["zip"]:
    raise SystemExit("Incorrect worker availability or format policy")
c.close()
for key,expected in [(b"wrong",422),(b"synthetic",200)]:
    c=http.client.HTTPSConnection("127.0.0.1",9443,context=ctx,timeout=92)
    c.request("POST","/zip",bytes([len(key)])+key+data,{"X-Spark-Envelope":"1"})
    r=c.getresponse()
    if r.status != expected: raise SystemExit("encrypted ZIP failed: %d" % r.status)
    if expected==200:
        proof=json.load(r)
        if proof["encrypted"] is not True or proof["status"]!="clean" or proof["sha256"]!=hashlib.sha256(data).hexdigest():
            raise SystemExit("invalid verdict")
    c.close()
' < "$SCAN_DIR/sample.zip"
"${compose[@]}" exec -T scanner python3 -B probe.py
"${compose[@]}" exec -T scanner python3 -B probe.py "$SCAN_HOST"
echo 'PASS: encrypted archive, wrong password and strict TLS health via IP and DNS'
