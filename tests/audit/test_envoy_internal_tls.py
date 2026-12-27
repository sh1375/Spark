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
