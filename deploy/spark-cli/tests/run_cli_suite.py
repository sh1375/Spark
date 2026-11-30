#!/usr/bin/env python3
"""Run every CLI test file separately to prevent package-name shadowing."""
import os
from pathlib import Path
import subprocess
import sys

CLI = Path(__file__).resolve().parents[1]
env = {**os.environ, "PYTHONPATH": str(CLI)}
# Test fixtures, not the host or production services, require package directory modes.
os.umask(0o022)
failed = []
paths = sorted((CLI / "tests").rglob("test_*.py"))
if not paths:
    raise SystemExit("No tests discovered")
for path in paths:
    print(f"=== {path.relative_to(CLI)} ===", flush=True)
    code = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", str(path.parent), "-p", path.name, "-v"], cwd=CLI.parent.parent, env=env).returncode
    print(f"FILE_EXIT={code}", flush=True)
    if code:
        failed.append(str(path.relative_to(CLI)))
print(f"{len(paths)-len(failed)}/{len(paths)} test files passed")
if failed:
    print("Failed: " + ", ".join(failed))
raise SystemExit(bool(failed))
