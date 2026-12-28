import importlib.util
import pathlib
import unittest

root=pathlib.Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('tls',root/'deploy/security/envoy_internal_tls.py')
tls=importlib.util.module_from_spec(spec); spec.loader.exec_module(tls)
FIXTURE="""resources:
  - '@type': type.googleapis.com/envoy.config.listener.v3.Listener
    name: supabase
    address:
      socket_address:
        address: 0.0.0.0
        port_value: 8000
    filter_chains:
      - filters:
          - name: envoy.filters.network.http_connection_manager
            typed_config:
              route_config:
                name: supabase_route
                virtual_hosts:
                  - name: spark_original
                    domains: ['*']
"""
class TlsStageTest(unittest.TestCase):
    def test_exact_copy_preserves_filters(self):
        out=tls.stage(FIXTURE)
        self.assertTrue(out.startswith(FIXTURE))
        self.assertEqual(out.count('name: spark_original'),2)
        self.assertEqual(out.count('port_value: 8443'),1)
        self.assertEqual(out.count('transport_socket:'),1)
        self.assertIn('TLSv1_2',out)
        self.assertIn('TLSv1_3',out)
        self.assertIn(tls.CERT,out)
        self.assertIn(tls.KEY,out)
    def test_refuse_nonpinned_shape_or_existing_tls(self):
        for bad in (FIXTURE.replace('port_value: 8000','port_value: 9999'),FIXTURE.replace('name: supabase\n','name: other\n'),tls.stage(FIXTURE)):
            with self.assertRaises(ValueError): tls.stage(bad)

    def test_auth_upstream_exact_validation(self):
        raw="""resources:
  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: auth
    connect_timeout: 5s

  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: rest
    connect_timeout: 5s
"""
        out=tls.stage_auth_cluster(raw)
        self.assertIn("sni: auth",out)
        self.assertIn("exact: auth",out)
        self.assertIn("trusted_ca:",out)
        self.assertEqual(out.count("transport_socket:"),1)
        self.assertTrue(out.endswith(raw[raw.index("  - '@type'",raw.index("name: auth")):]))
        with self.assertRaises(ValueError):tls.stage_auth_cluster(out)

    def test_storage_upstream_preserves_other_clusters_and_health_check(self):
        raw="""resources:
  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: storage
    load_assignment:
      cluster_name: storage
      endpoints:
        - lb_endpoints:
            - endpoint:
                address:
                  socket_address:
                    address: storage
                    port_value: 5000
    health_checks:
      - http_health_check:
          path: /status
  - '@type': type.googleapis.com/envoy.config.cluster.v3.Cluster
    name: realtime
    connect_timeout: 5s
"""
        out=tls.stage_storage_cluster(raw)
        self.assertIn("port_value: 5443",out)
        self.assertIn("sni: storage",out)
        self.assertIn("exact: storage",out)
        self.assertIn("/etc/envoy/spark-storage-trust/ca.crt",out)
        self.assertIn("path: /status",out)
        self.assertTrue(out.endswith(raw[raw.index("  - '@type'",raw.index("name: storage")):]))
        self.assertNotIn("port_value: 5000",out)
        for bad in [out,raw.replace("port_value: 5000","port_value: 5001"),
                    raw.replace("address: storage","address: elsewhere"),
                    raw.replace("load_assignment:", "transport_socket_matches: []\n    load_assignment:"),
                    raw.replace("path: /status","path: /status\n                  socket_address: {}")]:
            with self.assertRaises(ValueError):
                tls.stage_storage_cluster(bad)
