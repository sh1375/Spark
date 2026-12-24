"""Only signed vendor CVDs from a read-only release directory are accepted."""

from pathlib import Path
import subprocess
import time
import sys

DB = Path("/var/lib/clamav")
FILES = ("main.cvd", "daily.cvd", "bytecode.cvd")


def verify(root=DB):
    if set(p.name for p in root.iterdir()) != set(FILES):
        raise ValueError("Unexpected database contents")
    versions = {}
    for name in FILES:
        path = root / name
        if not path.is_file() or path.is_symlink():
            raise ValueError("Invalid database file")
        result = subprocess.run(
            ["sigtool", "--info", str(path)],
            timeout=45,
            capture_output=True,
            check=True,
        )
        if b"Verification OK" not in result.stdout:
            raise ValueError("Unsigned database")
        with path.open("rb") as f:
            fields = f.read(512).strip().split(b":")
        if len(fields) != 9 or fields[0] != b"ClamAV-VDB":
            raise ValueError("Invalid CVD header")
        versions[name] = int(fields[2])
        if name == "daily.cvd":
            versions["timestamp"] = int(fields[8])
    fresh(versions)
    if time.time() - versions["timestamp"] >= 3 * 86400:
        print(
            "WARNING: daily.cvd is at least three days old",
            file=sys.stderr,
            flush=True,
        )
    return versions


def fresh(versions):
    if not 0 <= time.time() - versions["timestamp"] < 7 * 86400:
        raise ValueError("Expired or future daily.cvd")
