import sys
from pathlib import Path
import unittest
root=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(root/"deploy/security"))
from stage_storage_realtime_tls import stage
RAW=(root/"tests/audit/fixtures/internal_transports_combined_cds.yaml").read_text()
class CombinedStage(unittest.TestCase):
    def test_exact_both_transports_and_existing_auth_unchanged(self):
        combined=stage(RAW)
        self.assertIn("address: storage\n                    port_value: 5443",combined)
        self.assertIn("address: realtime-tls\n                    port_value: 5444",combined)
        self.assertIn("exact: storage",combined)
        self.assertIn("exact: realtime-tls",combined)
        start=RAW.index("  - '@type'", RAW.index("name: auth"))
        self.assertTrue(combined.startswith(RAW[:start]))
        tail=RAW.rindex("  - '@type'")
        self.assertTrue(combined.endswith(RAW[tail:]))
        self.assertEqual(combined.count("transport_socket:"),3)
        self.assertNotIn("port_value: 4000",combined)
        self.assertNotIn("port_value: 5000",combined)
    def test_mismatch_refused(self):
        for bad in (stage(RAW),RAW.replace("port_value: 4000","port_value: 4001"),
                    RAW.replace("port_value: 5000","port_value: 5001")):
            with self.assertRaises(ValueError):stage(bad)
if __name__=="__main__":unittest.main()
