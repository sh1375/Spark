"""No network namespace creation, Docker socket, TLS material or network interface."""

import ctypes, hashlib, json
import os
from pathlib import Path
import re
import signal
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time

from database import verify

ROOT = Path(__file__).resolve().parent
ENGINE = shutil.which("clamscan", path="/usr/local/bin:/usr/bin")
MAX = 52428800
PARSER_WALL = 12
AV_WALL = 32
SCAN_WALL = PARSER_WALL + 2 * AV_WALL


def remaining(end, ceiling):
    left = end - time.monotonic()
    if left <= 0:
        raise TimeoutError("Scan deadline exceeded")
    return min(left, ceiling)


def isolated(cmd, data, timeout):
    with tempfile.TemporaryDirectory() as work:
        env = {
            "HOME": work,
            "TMPDIR": work,
            "PATH": "/usr/local/bin:/usr/bin",
            "LIBARCHIVE": "libarchive.so.13",
        }
        with subprocess.Popen(
            [sys.executable, "-I", ROOT / "sandbox.py", *cmd],
            cwd=work,
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
            close_fds=True,
        ) as proc:
            try:
                output, _ = proc.communicate(data, timeout=timeout)
                return proc.returncode, output
            finally:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


def antivirus(data, timeout, *, checked_envelope=False):
    return isolated(
        [
            ENGINE,
            "--database=/var/lib/clamav",
            "--alert-encrypted=no" if checked_envelope else "--alert-encrypted=yes",
            "--alert-exceeds-max=yes",
            "--max-filesize=50M",
            "--max-scansize=150M",
            "--max-files=512",
            "--max-recursion=6",
            "--no-summary",
            "-",
        ],
        data,
        min(timeout, AV_WALL),
    )


# Internal IPC rejection codes. Only fixed categories leave the scanner; never
# expose ClamAV signatures, parser exception text, passwords or file names.
FORMAT_REJECT = 460
MALWARE_REJECT = 461
LIMIT_REJECT = 462
ARCHIVE_REJECT = 463
ENCRYPTED_REJECT = 464
UNKNOWN_REJECT = 422


def antivirus_rejection(output):
    # Exit code 1 also covers heuristic encrypted/limit alerts, so FOUND
    # alone is not evidence that the file is infected.
    alerts = re.findall(rb"(?m)^[^\r\n]*: ([^\r\n]+) FOUND\r?$", output)
    if not alerts:
        return UNKNOWN_REJECT
    if any(a.startswith(b"Heuristics.Limits.Exceeded") for a in alerts):
        return LIMIT_REJECT
    if any(a.startswith(b"Heuristics.Encrypted.") for a in alerts):
        return ENCRYPTED_REJECT
    return MALWARE_REJECT


def scan(data, ext, versions, password=b""):
    if not re.fullmatch(r"[a-z0-9]{2,5}|tar\.gz", ext) or not 0 < len(data) <= MAX:
        return FORMAT_REJECT
    try:
        return inspect_payload(data, ext, password, time.monotonic() + SCAN_WALL)
    except (TimeoutError, subprocess.TimeoutExpired, OSError):
        return 503


def inspect_payload(data, ext, password, end):
    args = [ROOT / "venv/bin/python", "-I", ROOT / "inspect_file.py", ext]
    payload = data
    if password:
        args.append("locked")
        payload = bytes([len(password)]) + password + data
    code, clear = isolated(args, payload, remaining(end, PARSER_WALL))
    if code:
        return (ARCHIVE_REJECT if password else FORMAT_REJECT) if code == 42 else 503
    if password:
        if not clear.startswith(b"PK\x03\x04") or len(clear) > MAX:
            return 503
        code, output = antivirus(clear, remaining(end, AV_WALL))
        if code == 1:
            return antivirus_rejection(output)
        if code != 0 or not output.strip().endswith(b": OK"):
            return 503
    code, output = antivirus(
        data, remaining(end, AV_WALL), checked_envelope=bool(password)
    )
    if code == 1:
        return antivirus_rejection(output)
    if time.monotonic() >= end:
        return 503
    return 200 if code == 0 and output.strip().endswith(b": OK") else 503


def acceptance():
    if (
        os.getuid() != 65532
        or set(os.listdir("/sys/class/net")) != {"lo"}
        or Path("/etc/spark-scan/server.key").exists()
    ):
        raise RuntimeError("Worker containment check failed")
    status = dict(
        line.split(":", 1)
        for line in Path("/proc/self/status").read_text().splitlines()
        if ":" in line
    )
    if (
        int(status["CapEff"], 16)
        or int(status["NoNewPrivs"]) != 1
        or int(status["Seccomp"]) != 2
        or not os.statvfs("/").f_flag & os.ST_RDONLY
    ):
        raise RuntimeError("Worker security policy mismatch")
    version = subprocess.check_output([ENGINE, "--version"], text=True)
    if not re.match(r"^ClamAV 1\.4\.7(?:/|\s|$)", version):
        raise RuntimeError("Unapproved engine")
    code, _ = isolated(
        [
            sys.executable,
            "-I",
            "-c",
            """
import socket, sys
for kind in (socket.AF_INET,socket.AF_UNIX):
    try: socket.socket(kind)
    except PermissionError: continue
    sys.exit(1)
""",
        ],
        b"",
        5,
    )
    if code:
        raise RuntimeError("Sandbox socket denial failed")
    versions = verify()
    if scan(b"spark healthy sample", "txt", versions) != 200:
        raise RuntimeError("Clean sample failed")
    # Standard non-executable antivirus test string, never written to Storage.
    sample = (
        rb"X5O!P%@AP[4\PZX54(P^)7CC)7}$" + b"EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
    )
    if len(sample) != 68:
        raise RuntimeError("Invalid EICAR fixture")
    code, result = antivirus(sample, AV_WALL)
    if code != 1 or b"eicar" not in result.lower() or b"FOUND" not in result:
        raise RuntimeError("EICAR detection failed")
    print("Containment, CVD verification, clean sample and EICAR passed", flush=True)
    return versions


def serve():
    if ctypes.CDLL(None).prctl(4, 0, 0, 0, 0) != 0:
        raise RuntimeError("Cannot isolate supervisor")
    versions = acceptance()
    ready = True
    while True:
        try:
            with socket.socket(socket.AF_UNIX) as conn:
                conn.connect("/run/spark-ipc/scan.sock")
                with conn.makefile("rb") as f:
                    length, ext = struct.unpack("!I8s", f.read(12))
                    # A zero-length readiness frame can never return a scan proof.
                    if length == 0 and ext == b"status\0\0":
                        conn.sendall(b"ready" if ready else b"error")
                        continue
                    if not 0 < length <= MAX:
                        continue
                    conn.settimeout(5)
                    size = f.read(1)[0]
                    password = f.read(size)
                    if len(password) != size:
                        continue
                    data = f.read(length)
                    if len(data) != length:
                        continue
                    result = scan(
                        data, ext.rstrip(b"\0").decode("ascii"), versions, password
                    )
                    if result in (200, 503):
                        ready = result == 200
                    if result == 200:
                        proof = json.dumps(
                            dict(
                                status="clean",
                                engine="ClamAV 1.4.7",
                                daily=versions["daily.cvd"],
                                main=versions["main.cvd"],
                                bytecode=versions["bytecode.cvd"],
                                timestamp=versions["timestamp"],
                                sha256=hashlib.sha256(data).hexdigest(),
                                encrypted=bool(password),
                            )
                        ).encode()
                        conn.sendall(b"200" + proof)
                        continue
                    conn.sendall(str(result).encode())
        except Exception:
            time.sleep(0.3)
        finally:
            data = password = None


if __name__ == "__main__":
    if sys.argv[1:] == ["--test"]:
        acceptance()
    else:
        serve()
