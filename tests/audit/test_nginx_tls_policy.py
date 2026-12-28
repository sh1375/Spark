#!/usr/bin/env python3
"""Check all Spark-owned TLS server snippets and OpenSSL's cipher interpretation."""
import pathlib
import re
import subprocess
import unittest

ROOT=pathlib.Path(__file__).resolve().parents[2]
SOURCES=[
    "deploy/spark-cli/lib/installation-universal-base.sh",
    "deploy/spark-cli/lib/airgap-runtime.sh",
    "deploy/auth-policy/native-code-candidate/auth-origin.nginx.example.conf",
    "deploy/spark-cli/roles/reverse_proxy/config.py",
]
CIPHERS="ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256"

class TLSProfile(unittest.TestCase):
    def test_generated_server_profiles(self):
        for file in SOURCES:
            with self.subTest(file=file):
                source=(ROOT / file).read_text().replace(r"\n", "\n")
                for directive in [
                    "ssl_protocols TLSv1.2 TLSv1.3;",
                    "ssl_ciphers "+CIPHERS+";",
                    "ssl_prefer_server_ciphers on;",
                ]:
                    self.assertIn(directive, source)
                self.assertEqual(len(re.findall(r"(?m)^\s*ssl_ciphers\s+[^;]+;", source)), 1)

    def test_openssl_expands_to_exact_tls12_suites(self):
        # TLS 1.3 is not governed by ssl_ciphers. Inspect only TLS 1.2 output.
        result=subprocess.run(["openssl", "ciphers", "-s", "-tls1_2", CIPHERS],
                              check=True, capture_output=True, text=True)
        self.assertEqual(set(result.stdout.strip().split(":")), set(CIPHERS.split(":")))

if __name__=="__main__":
    unittest.main()
