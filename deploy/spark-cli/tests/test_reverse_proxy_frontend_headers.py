import importlib.util
import re
import unittest
from pathlib import Path

from config.models import EnvironmentConfig, NodeConfig, ReverseProxyConfig, ReverseProxyTLSConfig

# The test tree also has a roles package. Load the production renderer by path
# so unittest discovery cannot select the fixture package instead.
renderer_path = Path(__file__).resolve().parents[1] / "roles/reverse_proxy/config.py"
renderer_spec = importlib.util.spec_from_file_location("spark_reverse_proxy_renderer", renderer_path)
renderer = importlib.util.module_from_spec(renderer_spec)
renderer_spec.loader.exec_module(renderer)
ReverseProxyConfigManager = renderer.ReverseProxyConfigManager


def render(host):
    return ReverseProxyConfigManager.render(EnvironmentConfig(
        name="synthetic",
        nodes={"web": NodeConfig("application", "127.0.0.1"),
               "db": NodeConfig("database", "127.0.0.2")},
        reverse_proxy=ReverseProxyConfig(
            public_host=host,
            tls=ReverseProxyTLSConfig(certificate_file="/test/cert.pem", key_file="/test/key.pem"),
        ),
    ))


class ReverseProxyHeadersTests(unittest.TestCase):
    def test_tls_only_modern_protocols_and_aead_cipher_suites(self):
        rendered = render("spark.example.invalid")
        self.assertIn("ssl_protocols TLSv1.2 TLSv1.3;", rendered)
        self.assertIn("ssl_prefer_server_ciphers on;", rendered)
        self.assertEqual(re.findall(r"ssl_ciphers ([^;]+);", rendered), [
            "ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-RSA-CHACHA20-POLY1305:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256"
        ])

    def test_frontend_has_baseline_defaults_and_always_on_error(self):
        rendered = render("spark.example.invalid")
        before_root, frontend = rendered.split("    location / {", 1)
        for header, default in {
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "SAMEORIGIN",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "Permissions-Policy": "camera=(self), microphone=(self), geolocation=(), display-capture=(self)",
        }.items():
            key = header.lower().replace("-", "_")
            found = re.search(
                r'map \$upstream_http_' + key + r' (\$[a-z0-9_]+) \{ "" "' +
                re.escape(default) + r'"; default ""; \}', before_root
            )
            self.assertIsNotNone(found, header)
            self.assertIn(f"add_header {header} {found.group(1)} always;", frontend)
        self.assertNotIn("add_header", before_root)
        self.assertIn("proxy_pass http://127.0.0.1:80;", frontend)
        self.assertNotIn("proxy_hide_header", rendered)

    def test_host_scopes_maps_without_changing_the_render_determinism(self):
        a = render("spark.example.invalid")
        b = render("other.example.invalid")
        pattern = r"add_header X-Content-Type-Options (\$[a-z0-9_]+)"
        self.assertNotEqual(re.search(pattern, a).group(1), re.search(pattern, b).group(1))
        self.assertEqual(a, render("spark.example.invalid"))


if __name__ == "__main__":
    unittest.main()
