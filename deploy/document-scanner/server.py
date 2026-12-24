"""Internal TLS endpoint. No host ports or external network."""

from pathlib import Path
import json, hashlib, http.server, re, ssl

import socket, struct, time, threading

MAX = 52428800
REJECTIONS = {
    b"460": "FORMAT",
    b"461": "MALWARE",
    b"462": "SCAN_LIMIT",
    b"463": "ARCHIVE_CONTENT",
    b"464": "ENCRYPTED_CONTENT",
    b"422": "CONTENT",
}


def scan(data, ext, *, probe=False, password=b"", verdict=None):
    if not re.fullmatch(r"[a-z0-9]{2,5}|tar\.gz", ext):
        if verdict is not None:
            verdict["code"] = "FORMAT"
        return 422
    policy = Path("/etc/spark-scan/enabled")
    if not probe and ext not in policy.read_text().split():
        return 503
    # The gateway owns the socket directory. The offline worker only connects.
    return exchange(listener.accept()[0], data, ext, password, verdict)


def exchange(conn, data, ext, password=b"", verdict=None):
    with conn:
        end = time.monotonic() + 79
        conn.settimeout(3)
        conn.sendall(
            struct.pack("!I8s", len(data), ext.encode("ascii"))
            + bytes([len(password)])
            + password
            + data
        )
        def receive(limit):
            value = bytearray()
            while len(value) < limit:
                left = end - time.monotonic()
                if left <= 0:
                    raise TimeoutError()
                conn.settimeout(left)
                chunk = conn.recv(limit - len(value))
                if not chunk:
                    break
                value.extend(chunk)
            return bytes(value)

        result = receive(3)
        if result != b"200":
            if result in REJECTIONS:
                if verdict is not None:
                    verdict["code"] = REJECTIONS[result]
                return 422
            return 503
        try:
            raw = receive(1025)
            if len(raw) > 1024:
                return 503
            proof = json.loads(raw)
            if (
                proof["status"] != "clean"
                or proof["sha256"] != hashlib.sha256(data).hexdigest()
                or proof["encrypted"] != bool(password)
            ):
                return 503
            if verdict is not None:
                verdict.update(proof)
            return 200
        except Exception:
            return 503


class ScanGate:
    """One bounded scan slot; availability is an admission hint, never a proof."""
    def __init__(self):
        self.slot = threading.Lock()
        self.ready = False
        self.until = 0.0

    def enter(self, timeout=0):
        if not self.slot.acquire(timeout=timeout):
            return False
        self.until = time.monotonic() + 90
        return True

    def leave(self):
        self.until = 0.0
        self.slot.release()

    def record(self, status):
        if status in (200, 503):
            self.ready = status == 200

    def available(self):
        if not self.enter():
            # A recently ready worker can be occupied by an in-flight request.
            # Do not consume a worker connection or pretend this is a scan proof.
            return self.ready and time.monotonic() < self.until
        try:
            with listener.accept()[0] as conn:
                conn.settimeout(1)
                conn.sendall(struct.pack("!I8s", 0, b"status"))
                self.ready = conn.recv(5, socket.MSG_WAITALL) == b"ready"
        except Exception:
            self.ready = False
        finally:
            self.leave()
        return self.ready


gate = ScanGate()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        try:
            if self.path == "/availability":
                if not gate.available():
                    raise RuntimeError("Unavailable")
                enabled = Path("/etc/spark-scan/enabled").read_text().split()
                body = json.dumps(enabled).encode()
                self.send_response(200)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            ok = False
            if self.path == "/health":
                if not gate.enter():
                    self.send_response(429)
                    self.end_headers()
                    return
                try:
                    status = scan(b"spark health", "txt", probe=True)
                    gate.record(status)
                    ok = status == 200
                except Exception:
                    gate.record(503)
                    raise
                finally:
                    gate.leave()
        except Exception:
            ok = False
        self.send_response(200 if ok else 503)
        self.end_headers()
        if ok:
            self.wfile.write(b"ready")

    def do_POST(self):
        status = 503
        body = b""
        # At most one request may allocate a file buffer or use the worker.
        # Short readiness exchanges may finish before a scan is admitted.
        if not gate.enter(timeout=3):
            self.send_response(429)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        try:
            self.connection.settimeout(8)
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX or self.headers.get("Transfer-Encoding"):
                raise ValueError()
            data = self.rfile.read(size)
            if len(data) != size:
                raise ValueError()
            ext = self.path[1:]
            password = b""
            if self.headers.get("X-Spark-Envelope") == "1":
                size = data[0]
                password, data = data[1 : size + 1], data[size + 1 :]
                if not size or not data:
                    raise ValueError()
            proof = {}
            try:
                status = scan(data, ext, password=password, verdict=proof)
                gate.record(status)
            except Exception:
                gate.record(503)
                raise
            if status == 200 or status == 422:
                body = json.dumps(proof).encode()
        except Exception:
            status = 503
        finally:
            gate.leave()
        self.send_response(status)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class InternalServer(http.server.ThreadingHTTPServer):
    request_queue_size = 2
    slot = threading.BoundedSemaphore(6)

    def process_request(self, request, client_address):
        if not self.slot.acquire(blocking=False):
            try:
                request.settimeout(1)
                request.sendall(b"HTTP/1.1 429 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slot.release()
            raise

    def process_request_thread(self, request, client_address):
        # Bound slow headers and trickled bodies as well as worker waits.
        timer = threading.Timer(90, self.shutdown_request, (request,))
        try:
            timer.start()
            super().process_request_thread(request, client_address)
        finally:
            timer.cancel()
            self.slot.release()

    def get_request(self):
        conn, peer = super().get_request()
        conn.settimeout(8)
        try:
            return ctx.wrap_socket(conn, server_side=True), peer
        except Exception:
            conn.close()
            raise


if __name__ == "__main__":
    path = Path("/run/spark-ipc/scan.sock")
    path.unlink(missing_ok=True)
    listener = socket.socket(socket.AF_UNIX)
    listener.bind(str(path))
    path.chmod(0o600)
    listener.listen(1)
    listener.settimeout(2)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain("/etc/spark-scan/server.crt", "/etc/spark-scan/server.key")
    server = InternalServer(("0.0.0.0", 9443), Handler)
    server.serve_forever()
