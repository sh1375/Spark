import importlib.util
from pathlib import Path
import unittest
P=Path(__file__).resolve().parents[2]/"deploy/security/gateway_tls_cutover.py"
spec=importlib.util.spec_from_file_location("gateway_tls_cutover",P)
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class GatewayTLSCutover(unittest.TestCase):
    def test_literal_route_and_uri_preserved(self):
        old="location / {\n  proxy_pass http://127.0.0.1:8000/functions/v1/foo; # known\n  proxy_pass_header X-Spark;\n}\nlocation /guard {\n proxy_pass http://127.0.0.1:8098;\n}\n"
        new,n=m.nginx(old,"18443","/opt/spark/trust/ca.crt")
        self.assertEqual(n,1)
        self.assertIn("proxy_pass https://127.0.0.1:18443/functions/v1/foo; # known",new)
        for setting in ["proxy_ssl_verify on;","proxy_ssl_server_name on;","proxy_ssl_name api-gw;","proxy_ssl_protocols TLSv1.2 TLSv1.3;","proxy_ssl_trusted_certificate /opt/spark/trust/ca.crt;","proxy_pass http://127.0.0.1:8098;"]:
            self.assertIn(setting,new)
        self.assertNotIn("proxy_ssl_verify off",new)
    def test_refuse_noncanonical_input(self):
        with self.assertRaises(ValueError):m.nginx("proxy_pass http://127.0.0.1:8000;","8098","/opt/spark/ca.crt")
        with self.assertRaises(ValueError):m.nginx("proxy_pass http://127.0.0.1:8000;","8443","/etc/../ca.crt")
        with self.assertRaises(ValueError):m.nginx("proxy_pass\n http://127.0.0.1:8000;","8443","/opt/spark/ca.crt")
    def test_cron_existing_headers_preserved(self):
        old="ExecStart=/usr/bin/curl --fail --silent -X POST http://127.0.0.1:8000/functions/v1/send-daily-meetings -H x-cron-secret:${TEST_SECRET} --data '{}'\n"
        updated,n=m.systemd(old,"8443","/opt/spark/ca.crt")
        self.assertEqual(n,1)
        self.assertIn("--cacert /opt/spark/ca.crt --proto '=https'",updated)
        self.assertIn("https://127.0.0.1:8443/functions/v1/send-daily-meetings -H x-cron-secret:${TEST_SECRET}",updated)
        with self.assertRaises(ValueError):m.systemd(old.replace("--fail","--insecure"),"8443","/opt/spark/ca.crt")
if __name__=="__main__":unittest.main()
