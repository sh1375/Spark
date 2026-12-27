import importlib.util,pathlib,unittest
root=pathlib.Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('hba',root/'deploy/security/postgres_scoped_tls_hba.py')
hba=importlib.util.module_from_spec(spec);spec.loader.exec_module(hba)
class HbaTest(unittest.TestCase):
 def test_scoped_reject_before_existing_rules(self):
    raw='host all all 10.0.0.0/8 scram-sha-256\n'
    result=hba.render(raw,'10.0.1.0/24,2001:db8::/64')
    self.assertTrue(result.endswith(raw))
    self.assertLess(result.index('hostssl'),result.index('host all all'))
    self.assertIn('0.0.0.0/0 reject',result)
    self.assertIn('::/0 reject',result)
    for bad in ('','0.0.0.0/0','::/0','10.0.1.1/24'):
        with self.assertRaises(ValueError):hba.render(raw,bad)
    with self.assertRaises(ValueError):hba.render(result,'10.0.1.0/24')
