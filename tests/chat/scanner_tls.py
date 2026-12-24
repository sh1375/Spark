"""Run with Python 3.13 and deno on PATH. No Docker or scanner data needed."""
import http.server
import json
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/document-scanner"))
import manager


class Endpoint(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Length", "8")
        self.end_headers()
        self.wfile.write(b"tls-test")

    def log_message(self, *args):
        pass


class TLS(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.folder = root / "1"
        self.host = "spark-scan-1"
        self.tls = self.folder / "tls"
        self.ca = self.tls / "ca.crt"
        self.other = root / "2/tls/ca.crt"
        # Only the production UID transfer needs root.
        with patch.object(manager.os, "chown"):
            for name in ("1", "2"):
                folder = root / name
                folder.mkdir()
                config = manager.issue(folder, "spark-scan-" + name)
                (folder / "scanner.json").write_text(json.dumps(config))
        self.assertEqual({p.name for p in self.tls.iterdir()}, {"ca.crt", "server.crt", "server.key"})
        self.assertEqual((self.tls / "server.key").stat().st_mode & 0o777, 0o600)

    def serve(self):
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(self.tls / "server.crt", self.tls / "server.key")
        server = self.enterContext(http.server.HTTPServer(("127.0.0.1", 0), Endpoint))
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        return server.server_address

    def test_publication(self):
        mount = self.folder / "edge"
        (mount / "main").mkdir(parents=True)
        manager.publish(self.folder, mount)
        dest = mount / "main/scanner.json"
        previous = dest.read_bytes()
        (self.folder / "scanner.json").write_text((self.other.parents[1] / "scanner.json").read_text())
        with self.assertRaises(ValueError):
            manager.publish(self.folder, mount)
        self.assertEqual(dest.read_bytes(), previous)
        with self.assertRaises(subprocess.CalledProcessError):
            manager.verify_tls(self.tls, "spark-scan-2")

    def test_python(self):
        addr = self.serve()

        def request(host, ca):
            ctx = ssl.create_default_context(cafile=ca)
            self.assertTrue(ctx.verify_flags & ssl.VERIFY_X509_STRICT)
            with socket.create_connection(addr, timeout=4) as sock:
                with ctx.wrap_socket(sock, server_hostname=host) as conn:
                    conn.sendall(b"GET / HTTP/1.0\r\n\r\n")
                    with conn.makefile("rb") as stream:
                        self.assertTrue(stream.read().endswith(b"tls-test"))

        for host in (self.host, "127.0.0.1"):
            request(host, self.ca)
        for host, ca in [(self.host, self.other), ("spark-scan-2", self.ca)]:
            with self.assertRaises(ssl.SSLCertVerificationError):
                request(host, ca)

    def test_deno(self):
        _, port = self.serve()
        subprocess.run([
            "deno", "run", "--no-config", "--no-prompt",
            f"--allow-net=127.0.0.1:{port},localhost:{port}",
            f"--allow-read={self.ca},{self.other}",
            Path(__file__).with_suffix(".ts"), str(port), self.ca, self.other,
        ], check=True, timeout=20)


if __name__ == "__main__":
    unittest.main()
