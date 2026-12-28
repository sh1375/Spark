import importlib.util
from pathlib import Path
import unittest
root=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location("rt",root/"deploy/security/realtime_upstream_tls.py")
rt=importlib.util.module_from_spec(spec);spec.loader.exec_module(rt)
raw="""resources:
  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: realtime
    type: STRICT_DNS
    load_assignment:
      cluster_name: realtime
      endpoints:
        - lb_endpoints:
            - endpoint:
                address:
                  socket_address:
                    address: realtime
                    port_value: 4000
    health_checks:
      - http_health_check:
          path: /health
  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: storage
    connect_timeout: 5s
"""
class RealtimeStage(unittest.TestCase):
    def test_strict_tls_and_other_cluster_preserved(self):
        out=rt.stage(raw)
        self.assertIn("address: realtime-tls\n                    port_value: 5444",out)
        self.assertIn("exact: realtime-tls",out)
        self.assertIn("dns_lookup_family: V4_ONLY",out)
        self.assertIn("/etc/envoy/spark-realtime-trust/ca.crt",out)
        self.assertIn("path: /health",out)
        self.assertTrue(out.endswith(raw[raw.index("  - '@type'",raw.index("name: realtime")):]))
        self.assertNotIn("port_value: 4000",out)
    def test_official_compose_container_dns_name(self):
        alias=raw.replace("address: realtime\n", "address: realtime-dev.supabase-realtime\n")
        self.assertEqual(rt.stage(alias),rt.stage(raw))
        with self.assertRaises(ValueError):
            rt.stage(alias.replace("realtime-dev.supabase-realtime", "realtime-dev.supabase-realtime.invalid"))
    def test_refuse_unsupported_shapes(self):
        for bad in (rt.stage(raw),raw.replace("port_value: 4000","port_value: 4001"),
                    raw.replace("load_assignment:", "transport_socket_matches: []\n    load_assignment:"),
                    raw.replace("address: realtime","address: elsewhere"),raw.replace("type: STRICT_DNS","type: STRICT_DNS\n    dns_lookup_family: ALL")):
            with self.assertRaises(ValueError):rt.stage(bad)
if __name__=="__main__":unittest.main()
