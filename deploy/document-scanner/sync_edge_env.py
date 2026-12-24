"""Synchronize the active signed scanner's public trust into Edge's env file.

Run as root after scanner install/update/rollback; recreate only the functions
service, then run scanner health to attach it to the private scanner network.
This intentionally does not restart containers or change attachment policy.
"""
import base64
import json
import os
from pathlib import Path
import re
import stat

from manager import ROOT, atomic, check_installed, verify_tls

ENV = Path("/etc/spark/functions-extra.env")
KEYS = ("SPARK_SCANNER_HOST", "SPARK_SCANNER_CA_B64")


def main():
    if os.geteuid() != 0:
        raise PermissionError("Root required")
    state = json.loads((ROOT / "state.json").read_text())
    version = state.get("current")
    if type(version) is not int or not 1 <= version < 10**16:
        raise ValueError("Invalid active scanner release")
    folder = ROOT / str(version)
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError("Invalid scanner release directory")
    check_installed(folder)
    host = f"spark-scan-{version}"
    verify_tls(folder / "tls", host)
    ca = (folder / "tls/ca.crt").read_text()
    if json.loads((folder / "scanner.json").read_text()) != dict(host=host, ca=ca):
        raise ValueError("Scanner trust configuration mismatch")
    encoded = base64.b64encode(ca.encode("ascii")).decode("ascii")
    if not 0 < len(encoded) <= 16384:
        raise ValueError("Invalid scanner CA length")
    meta = ENV.lstat()
    if not stat.S_ISREG(meta.st_mode) or meta.st_uid != 0:
        raise ValueError("Root-owned regular Edge env file required")
    before = ENV.read_text()
    # Do not log or alter any other settings, including credentials.
    retained = [
        line for line in before.splitlines()
        if not any(re.match(r"^\s*(?:export\s+)?" + key + r"\s*=", line) for key in KEYS)
    ]
    after = "\n".join(retained + [
        f"{KEYS[0]}={host}", f"{KEYS[1]}={encoded}"
    ]) + "\n"
    if before != after:
        atomic(ENV, after, 0o600)
        print("Scanner Edge environment synchronized; recreate functions service")
    else:
        print("Scanner Edge environment already synchronized")


if __name__ == "__main__":
    main()
