import pathlib, tempfile, unittest, importlib.util
p=pathlib.Path("deploy/auth-policy/bank-sso/ensure_keys.py")
spec=importlib.util.spec_from_file_location("bank_sso_keys",p)
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class BankSsoKeyTests(unittest.TestCase):
    def test_create_preserve_and_refuse_rotation(self):
        with tempfile.TemporaryDirectory() as d:
            f=pathlib.Path(d)/".env";f.write_text("OTHER=keep\n");f.chmod(0o600)
            with self.assertRaises(ValueError):m.ensure(f)
            self.assertTrue(m.ensure(f,True))
            first=f.read_text()
            self.assertIn("OTHER=keep",first)
            self.assertFalse(m.ensure(f,True))
            self.assertEqual(f.read_text(),first)
            self.assertEqual(f.stat().st_mode & 0o777,0o600)
            f.write_text(first.split("SPARK_BANK_SSO_ADMIN_KEY")[0])
            with self.assertRaises(ValueError):m.ensure(f,True)
            f.write_text("OTHER=keep\n")
            f.chmod(0o644)
            with self.assertRaises(ValueError):m.ensure(f,True)

if __name__=="__main__":unittest.main()
