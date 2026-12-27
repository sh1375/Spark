#!/usr/bin/env python3
"""Exercise the actual managed nginx CORS boundary with a reflecting upstream."""
import importlib.util
import pathlib
import tempfile
import threading
import unittest
import http.server
import socket
import subprocess
import http.client
import shutil
import time

MODULE = pathlib.Path(__file__).resolve().parents[2] / "deploy/spark-cli/lib/browser-cors.py"
spec = importlib.util.spec_from_file_location("browser_cors", MODULE)
cors = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cors)


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Reflect(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin", "*"))
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "authorization,apikey,content-type")
        for name in ("X-Forwarded-For","X-Forwarded-Host","X-Forwarded-Proto","X-Real-IP","X-Spark-Client-IP","X-User-ID","CF-Connecting-IP","Forwarded"):
            self.send_header("X-Observed-"+name,self.headers.get(name,"absent"))
        self.end_headers()
        self.wfile.write(b"synthetic")

    do_OPTIONS = do_GET
    def log_message(self, *_):
        pass


class BrowserCors(unittest.TestCase):
    def test_strict_configuration_and_idempotence(self):
        text = "server {\n    location /auth/v1/ { return 200; }\n}\nserver {\n    location / { return 200; }\n}\n"
        new, count = cors.render(text, "https://ui.example.invalid:8443,http://192.0.2.1,http://[2001:db8::1]")
        self.assertEqual(count, 1)
        self.assertEqual(cors.render(new, "https://ui.example.invalid:8443,http://192.0.2.1,http://[2001:db8::1]")[0], new)
        for bad in ("", "*", "null", "https://ui.example.invalid/path", "https://ui.example.invalid?x=1", "https://a@b", "https://ui.example.invalid:443", "https://ui.example.invalid;\n"):
            with self.assertRaises(ValueError):
                cors.render(text, bad)
        for bad in ("0.0.0.0/0","::/0","127.0.0.1","10.0.0.5/24","127.0.0.1/32, *"):
            with self.assertRaises(ValueError): cors.render(text,"https://ui.example.invalid",bad)
        trusted,c=cors.render(text,"https://ui.example.invalid","192.0.2.5/32,2001:db8::1/128")
        self.assertIn("set_real_ip_from 192.0.2.5/32;",trusted)
        self.assertEqual(cors.render(trusted,"https://ui.example.invalid","192.0.2.5/32,2001:db8::1/128")[0],trusted)
        with self.assertRaises(ValueError):
            cors.render("server {\n    location / { return 200; }\n}\n", "https://ui.example.invalid")
        with self.assertRaises(ValueError):
            cors.render(text.replace("location /auth", "add_header Access-Control-Allow-Origin *;\n    location /auth"), "https://ui.example.invalid")

    @unittest.skipUnless(shutil.which("nginx"), "native nginx unavailable")
    def test_real_proxy(self):
        upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Reflect)
        threading.Thread(target=upstream.serve_forever, daemon=True).start()
        self.addCleanup(upstream.shutdown)
        self.addCleanup(upstream.server_close)
        with tempfile.TemporaryDirectory() as work:
            listen = port()
            raw = f"""server {{
    listen 127.0.0.1:{listen};
    add_header Strict-Transport-Security "max-age=31536000" always;
    location /auth/v1/ {{
        proxy_pass http://127.0.0.1:{upstream.server_port};
    }}
    location /rest/v1/ {{
        proxy_pass http://127.0.0.1:{upstream.server_port};
    }}
    location /storage/v1/ {{
        proxy_pass http://127.0.0.1:{upstream.server_port};
    }}
    location /functions/v1/ {{
        proxy_pass http://127.0.0.1:{upstream.server_port};
    }}
    location /graphql/v1 {{
        proxy_pass http://127.0.0.1:{upstream.server_port};
    }}
}}
"""
            adjusted, count = cors.render(raw, "https://ui.example.invalid:8443,http://192.0.2.1,http://[2001:db8::1]")
            self.assertEqual(count, 1)
            path = pathlib.Path(work) / "nginx.conf"
            path.write_text(f"pid {work}/nginx.pid;\nerror_log {work}/error.log;\nevents {{}}\nhttp {{ access_log off;\nclient_body_temp_path {work}/body;\nproxy_temp_path {work}/proxy;\nfastcgi_temp_path {work}/fastcgi;\nuwsgi_temp_path {work}/uwsgi;\nscgi_temp_path {work}/scgi;\n{adjusted}\n}}")
            subprocess.run(["nginx", "-t", "-p", work, "-c", str(path)], check=True)
            server = subprocess.Popen(["nginx", "-p", work, "-c", str(path), "-g", "daemon off;"])
            try:
                for _ in range(50):
                    try:
                        with socket.create_connection(("127.0.0.1", listen), 0.1):
                            break
                    except OSError:
                        time.sleep(.05)
                for endpoint in ("auth", "rest", "storage", "functions"):
                    for method in ("GET", "OPTIONS"):
                        for origin, expected in ((None, 200), ("https://ui.example.invalid:8443", 200), ("http://192.0.2.1", 200), ("http://[2001:db8::1]", 200), ("null", 403), ("https://ui.example.invalid", 403), ("https://ui.example.invalid:8443.evil.invalid", 403), ("https://other.invalid", 403), ("HTTPS://ui.example.invalid:8443", 403), ("https://ui.example.invalid:8443, https://other.invalid", 403)):
                            conn = http.client.HTTPConnection("127.0.0.1", listen, timeout=3)
                            headers = {} if origin is None else {"Origin": origin}
                            headers.update({"X-Forwarded-For":"203.0.113.1","X-Real-IP":"203.0.113.1","X-Spark-Client-IP":"203.0.113.1","X-Forwarded-Host":"evil.invalid","X-Forwarded-Proto":"https","X-User-ID":"spoofed","CF-Connecting-IP":"203.0.113.1","Forwarded":"for=203.0.113.1"})
                            if method == "OPTIONS":
                                headers.update({"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,apikey,content-type"})
                            conn.request(method, f"/{endpoint}/v1/fixture", headers=headers)
                            response = conn.getresponse()
                            self.assertEqual(response.status, expected, (endpoint, method, origin))
                            expected_origin = origin if expected == 200 and origin is not None else None
                            self.assertEqual(response.getheader("Access-Control-Allow-Origin"), expected_origin)
                            self.assertEqual(response.getheader("Strict-Transport-Security"), "max-age=31536000")
                            if expected == 200:
                                self.assertEqual(response.getheader("X-Observed-X-Forwarded-For"),"127.0.0.1")
                                self.assertEqual(response.getheader("X-Observed-X-Real-IP"),"127.0.0.1")
                                self.assertEqual(response.getheader("X-Observed-X-Spark-Client-IP"),"127.0.0.1")
                                self.assertEqual(response.getheader("X-Observed-X-Forwarded-Proto"),"http")
                                self.assertEqual(response.getheader("X-Observed-X-Forwarded-Host"),"127.0.0.1")
                                for name in ("X-User-ID","CF-Connecting-IP","Forwarded"):
                                    self.assertEqual(response.getheader("X-Observed-"+name),"absent")
                                self.assertIn("no-store",response.getheader("Cache-Control"))
                                self.assertIn("frame-ancestors 'none'",response.getheader("Content-Security-Policy"))
                            response.read()
                            conn.close()
                for path in ("/graphql/v1","/rest/v1/rpc/graphql"):
                    conn=http.client.HTTPConnection("127.0.0.1",listen,timeout=3)
                    conn.request("POST",path,headers={"Content-Profile":"graphql_public","Origin":"https://ui.example.invalid:8443"})
                    self.assertEqual(conn.getresponse().status,404)
                    conn.close()
                conn=http.client.HTTPConnection("127.0.0.1",listen,timeout=3)
                conn.request("TRACE","/auth/v1/fixture")
                self.assertIn(conn.getresponse().status,(400,405))
                conn.close()
            finally:
                server.terminate()
                server.wait(timeout=10)


if __name__ == "__main__":
    unittest.main()
