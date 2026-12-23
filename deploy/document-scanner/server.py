"""Loopback-only bridge. Run unprivileged in the Edge network namespace."""

from pathlib import Path
import hashlib, http.server, os, re, ssl, subprocess, time

MAX = 52428800


def scan(data, ext):
    if not re.fullmatch(r"[a-z0-9]{2,5}|tar\.gz", ext):
        return 422
    policy = Path("/etc/spark-scan/enabled")
    if not policy.is_file() or ext not in policy.read_text().split():
        return 503
    if not any(
        os.path.isfile("/var/lib/clamav/" + name)
        and 0 <= time.time() - os.stat("/var/lib/clamav/" + name).st_mtime < 7 * 86400
        for name in ("daily.cvd", "daily.cld")
    ):
        return 503
    base = [
        "/usr/bin/prlimit",
        "--as=2147483648",
        "--cpu=15",
        "--nofile=128",
        "--fsize=104857600",
        "--",
        "/usr/bin/bwrap",
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--cap-drop",
        "ALL",
        "--clearenv",
        "--setenv",
        "LIBARCHIVE",
        "libarchive.so.13",
        "--setenv",
        "PATH",
        "/usr/bin",
        "--setenv",
        "HOME",
        "/tmp",
        "--ro-bind",
        "/usr",
        "/usr",
        "--symlink",
        "usr/bin",
        "/bin",
        "--symlink",
        "usr/lib",
        "/lib",
        "--symlink",
        "usr/lib64",
        "/lib64",
        "--ro-bind",
        "/opt/spark-scan",
        "/opt/spark-scan",
        "--ro-bind",
        "/var/lib/clamav",
        "/var/lib/clamav",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "--chdir",
        "/tmp",
        "--",
    ]
    end = time.monotonic() + 24
    for cmd in [
        [
            "/opt/spark-scan/venv/bin/python",
            "-I",
            "/opt/spark-scan/inspect_file.py",
            ext,
        ],
        [
            "/bin/sh",
            "-c",
            'clamscan "$@"; code=$?; if [ "$code" = 1 ]; then exit 42; fi; exit "$code"',
            "scan",
            "--database=/var/lib/clamav",
            "--alert-encrypted=yes",
            "--alert-exceeds-max=yes",
            "--max-filesize=50M",
            "--max-scansize=150M",
            "--max-files=512",
            "--max-recursion=6",
            "--fail-if-cvd-older-than=7",
            "--no-summary",
            "-",
        ],
    ]:
        status = subprocess.run(
            base + cmd,
            input=data,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=max(0.01, end - time.monotonic()),
        ).returncode
        if status:
            return 422 if status == 42 else 503
    return 200


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        status = 503
        body = b""
        try:
            self.connection.settimeout(8)
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX or self.headers.get("Transfer-Encoding"):
                raise ValueError()
            data = self.rfile.read(size)
            if len(data) != size:
                raise ValueError()
            ext = self.path[1:]
            status = scan(data, ext)
            if status == 200:
                body = (ext + ":" + hashlib.sha256(data).hexdigest()).encode()
        except Exception:
            status = 503
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain("/etc/spark-scan/server.crt", "/etc/spark-scan/server.key")
    server = http.server.HTTPServer(("127.0.0.1", 9443), Handler)
    server.socket = ctx.wrap_socket(server.socket, server_side=True)
    server.serve_forever()
