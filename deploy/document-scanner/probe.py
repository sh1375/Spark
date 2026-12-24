import json
import ssl
import sys
import urllib.error
import urllib.request

ctx = ssl.create_default_context(cafile="/etc/spark-scan/ca.crt")
client = urllib.request.build_opener(
    urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=ctx)
)
args = sys.argv[1:]
readiness = "--readiness" in args
hosts = [arg for arg in args if arg != "--readiness"]
host = hosts[0] if hosts else "127.0.0.1"
url = "https://" + host + ":9443"
if readiness:
    # Periodic Docker health checks must not compete with user scans. On a
    # genuine idle worker error, run a real health scan to allow recovery.
    try:
        with client.open(url + "/availability", timeout=5) as response:
            if response.status == 200 and isinstance(json.loads(response.read(1025)), list):
                raise SystemExit(0)
    except urllib.error.HTTPError as error:
        if error.code != 503:
            raise
with client.open(url + "/health", timeout=55) as response:
    if response.status != 200 or response.read() != b"ready":
        raise SystemExit(1)
