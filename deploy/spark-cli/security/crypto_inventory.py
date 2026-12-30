"""Source-only cryptographic inventory candidates; never reads runtime secrets.

Run against a committed checkout. Results contain paths and operation categories
only, not matching lines or configured values. Each candidate requires source
review; this inventory does not inspect installed binaries or external services.
"""
from __future__ import annotations

import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[3]
SOURCE_PATHS = (
    "*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs", "*.go", "*.py",
    "*.sh", "*.sql", "*.yaml", "*.yml", "*.conf", "*.toml",
    ":(exclude)deploy/spark-cli/security/crypto_inventory.py",
    ":(exclude,glob)**/test*/**", ":(exclude,glob)**/*.test.*",
    ":(exclude,glob)**/*.spec.*",
)
CATEGORIES = {
    "entropy_and_keys": r"getRandomValues|randomBytes|randomUUID|SystemRandom|os\.urandom|secrets\.(token_|choice)|gen_random_(bytes|uuid)|generateKey|openssl[[:space:]]+(rand|genpkey|genrsa|ecparam)|ssh-keygen",
    "encryption": r"AES[-_]?GCM|AES[-_]?CBC|CHACHA20|subtle\.(encrypt|decrypt)|aes\.NewCipher|cipher\.NewGCM|pgp_sym_(encrypt|decrypt)|pgsodium|vault\.(create_secret|update_secret|decrypted_secrets)",
    "hash_and_kdf": r"createHash|subtle\.digest|sha256|SHA-256|sha384|SHA-384|sha512|SHA-512|bcrypt|argon2|PBKDF2|pbkdf2|scrypt|crypt\(",
    "message_authentication": r"createHmac|HMAC|hmac\(|timingSafe(Equal|Compare)|subtle\.(sign|verify)|crypto/subtle|hmac\.Equal|compare_digest",
    "asymmetric_keys_and_signatures": r"Ed25519|ed25519|ECDSA|ecdsa|ECDH|RSA-PSS|RS256|ES256|JWT_KEYS|JWT_JWKS|openssl[[:space:]]+(pkeyutl|dgst|pkey)",
    "tls_and_certificates": r"ssl_(certificate|protocols|ciphers|verify_client)|sslmode|rejectUnauthorized|createSecureContext|minVersion|SSLContext|TLSv1\.[23]|openssl[[:space:]]+(req|x509|verify)|ciphersuites",
}


def git(*args: str, allow_no_match: bool = False) -> bytes:
    result = subprocess.run(
        ["git", "-C", str(ROOT), *args],
        capture_output=True,
        check=False,
        timeout=120,
    )
    if allow_no_match and result.returncode == 1:
        return b""
    result.check_returncode()
    return result.stdout


def discover() -> dict[str, object]:
    revision = git("rev-parse", "HEAD").decode("ascii").strip()
    rows: dict[str, list[str]] = {}
    for category, pattern in CATEGORIES.items():
        matches = git("grep", "-I", "-l", "-z", "-i", "-E", "-e", pattern,
                      revision, "--", *SOURCE_PATHS, allow_no_match=True)
        for raw in matches.split(b"\0"):
            if not raw:
                continue
            entry = raw.decode("utf-8", errors="replace")
            _, sep, path = entry.partition(":")
            if not sep or not path:
                raise RuntimeError("unexpected source inventory result")
            rows.setdefault(path, []).append(category)
    return {
        "revision": revision,
        "scope": "committed first-party source candidates; installed components and external services require separate inventory",
        "candidates": [
            {"path": path, "categories": sorted(rows[path])} for path in sorted(rows)
        ],
    }


if __name__ == "__main__":
    print(json.dumps(discover(), indent=2, ensure_ascii=False))
