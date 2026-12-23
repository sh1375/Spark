import ssl
import sys
import urllib.request

ctx = ssl.create_default_context(cafile="/etc/spark-scan/ca.crt")
client = urllib.request.build_opener(
    urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=ctx)
)
host = sys.argv[1] if len(sys.argv) > 1 else "127.0.0.1"
with client.open("https://" + host + ":9443/health", timeout=30) as response:
    if response.status != 200 or response.read() != b"ready":
        raise SystemExit(1)
