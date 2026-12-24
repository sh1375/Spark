#!/usr/bin/env bash
# Isolated test deployment: never joins app/Edge networks or writes Storage.
set -euo pipefail
[[ $EUID == 0 && $# == 2 ]] || { echo "Usage: $0 IMAGE CVD_DIR"; exit 64; }
export SCAN_IMAGE="$1" SCAN_HOST=spark-scan-1
docker image inspect "$SCAN_IMAGE" >/dev/null
SCAN_DIR=$(mktemp -d)
export SCAN_DIR
project="sparkbusy${SCAN_DIR##*.}"
compose=(docker compose -p "${project,,}" -f deploy/document-scanner/compose.yaml)
cleanup() {
  "${compose[@]}" down --timeout 5
  if [[ -d "$SCAN_DIR" && "$SCAN_DIR" == /tmp/tmp.* ]]; then
    rm -rf -- "$SCAN_DIR"
  fi
}
trap cleanup EXIT
mkdir "$SCAN_DIR/db"
cp -- "$2"/{main,daily,bytecode}.cvd "$SCAN_DIR/db/"
chmod 644 "$SCAN_DIR"/db/*.cvd
chmod 755 "$SCAN_DIR/db"
install -d -o 65532 -g 65532 -m 700 "$SCAN_DIR/ipc"
PYTHONPATH=deploy/document-scanner python3 -B -c 'from manager import issue,Path,os; issue(Path(os.environ["SCAN_DIR"]), "spark-scan-1")'
printf 'csv\ntxt\n' > "$SCAN_DIR/tls/enabled"
chmod 444 "$SCAN_DIR/tls/enabled"
"${compose[@]}" up -d --pull never --wait --wait-timeout 450
"${compose[@]}" logs worker | grep -F 'Containment, CVD verification, clean sample and EICAR passed'
"${compose[@]}" exec -T scanner python3 -B -c '
import hashlib, http.client, json, ssl, threading, time, subprocess
ctx = ssl.create_default_context(cafile="/etc/spark-scan/ca.crt")
assert ctx.verify_flags & ssl.VERIFY_X509_STRICT
def post(ext, value):
    c = http.client.HTTPSConnection("127.0.0.1",9443,context=ctx,timeout=92)
    c.request("POST","/"+ext,value)
    r = c.getresponse()
    status, data = r.status, json.load(r)
    c.close()
    return status, data

status, data = post("csv", b"not a CSV")
assert status == 422 and data == {"code":"FORMAT"}, (status,data)
print("FORMAT_PASS")
eicar = rb"X5O!P%@AP[4\PZX54(P^)7CC)7}$" + b"EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
status, data = post("txt",eicar)
assert status == 422 and data == {"code":"MALWARE"}, (status,data)
print("MALWARE_PASS")
sample = b"name,value\nsample,42\n"
status, data = post("csv",sample)
assert status == 200 and data["status"] == "clean" and data["sha256"] == hashlib.sha256(sample).hexdigest()
print("CLEAN_PASS")

# The actual ClamAV scan takes long enough that requests must overlap.
# Assert the first scan is still running so this cannot pass sequentially.
out = []
thread = threading.Thread(target=lambda: out.append(post("csv", sample)))
thread.start()
time.sleep(1)
assert thread.is_alive(), "scan did not overlap"
def availability():
    c = http.client.HTTPSConnection("127.0.0.1",9443,context=ctx,timeout=4)
    c.request("GET","/availability")
    r = c.getresponse()
    assert r.status == 200 and json.load(r) == ["csv", "txt"], r.status
    c.close()
for _ in range(3):
    availability()
    assert thread.is_alive(), "scan did not overlap availability"
subprocess.run(["python3", "-B", "probe.py", "--readiness"], timeout=7, check=True)
assert thread.is_alive(), "scan did not overlap health probe"
c = http.client.HTTPSConnection("127.0.0.1",9443,context=ctx,timeout=8)
c.request("POST","/csv",sample)
r = c.getresponse()
assert r.status == 429, r.status
c.close()
thread.join(92)
assert out and out[0][0] == 200 and out[0][1]["sha256"] == hashlib.sha256(sample).hexdigest(), out
availability()
print("CONTENTION_PASS: real scan, availability, Docker probe and bounded busy response")
'
