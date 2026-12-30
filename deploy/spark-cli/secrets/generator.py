from __future__ import annotations

import base64
import os
import random
import shutil
import string
import subprocess
import tempfile
from pathlib import Path

from .models import UPSTREAM_GENERATED_SECRETS


_ALNUM = string.ascii_letters + string.digits
_RNG = random.SystemRandom()


def generate_secure_password(length: int = 40) -> str:
    return "".join(_RNG.choice(_ALNUM) for _ in range(length))


def generate_hex_secret(bytes_count: int = 32) -> str:
    return os.urandom(bytes_count).hex()


def generate_urlsafe_secret(bytes_count: int = 48) -> str:
    return base64.urlsafe_b64encode(os.urandom(bytes_count)).rstrip(b"=").decode("ascii")


def generate_dashboard_username() -> str:
    return "studio-" + os.urandom(8).hex()


def generic_generator_for(key: str):
    if key == "DASHBOARD_USERNAME":
        return generate_dashboard_username
    return None


def _read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value
    return values


class SupabaseUpstreamSecretGenerator:
    def __init__(self, vendor_root: str | Path) -> None:
        self.vendor_root = Path(vendor_root)

    def generate(self) -> dict[str, str]:
        env_example = self.vendor_root / ".env.example"
        compose = self.vendor_root / "docker-compose.yml"
        generate_keys = self.vendor_root / "utils" / "generate-keys.sh"
        add_new_keys = self.vendor_root / "utils" / "add-new-auth-keys.sh"
        for path in (env_example, compose, generate_keys, add_new_keys):
            if not path.exists():
                raise RuntimeError(f"pinned Supabase package missing upstream key tooling: {path.name}")
        with tempfile.TemporaryDirectory(prefix="spark-supabase-keys-") as tmpdir:
            work = Path(tmpdir)
            shutil.copy2(env_example, work / ".env")
            (work / ".env").chmod(0o600)
            shutil.copy2(compose, work / "docker-compose.yml")
            shutil.copytree(self.vendor_root / "utils", work / "utils")
            subprocess.run(
                ["sh", "utils/generate-keys.sh", "--update-env"],
                cwd=work,
                check=True,
                timeout=120,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            (work / ".env").chmod(0o600)
            subprocess.run(
                ["sh", "utils/add-new-auth-keys.sh", "--update-env"],
                cwd=work,
                check=True,
                timeout=120,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            (work / ".env").chmod(0o600)
            values = _read_env(work / ".env")
        result = {key: values[key] for key in UPSTREAM_GENERATED_SECRETS if values.get(key)}
        missing = sorted(UPSTREAM_GENERATED_SECRETS - set(result))
        if missing:
            raise RuntimeError(f"upstream Supabase tooling did not generate required keys: {', '.join(missing)}")
        return result
