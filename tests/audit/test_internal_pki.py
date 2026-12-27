import pathlib, subprocess, sys, tempfile, unittest, stat
ROOT=pathlib.Path(__file__).resolve().parents[2]
TOOL=ROOT/"deploy/security/internal_pki.py"
class InternalPki(unittest.TestCase):
    def run_tool(self,*args,ok=True):
        result=subprocess.run([sys.executable,str(TOOL),*map(str,args)],capture_output=True,text=True)
        self.assertEqual(result.returncode==0,ok,result.stderr)
    def test_strict_tls_issuance_and_signer_controls_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp)
            self.run_tool("init-ca",root/"ca")
            self.run_tool("init-ca",root/"untrusted")
            self.run_tool("csr",root/"service","--name","test-service","--dns","unapproved.test")
            self.run_tool("issue",root/"ca",root/"service/service.csr",root/"issued","--purpose","server","--dns","approved.test","--ip","127.0.0.1")
            def verify(ca,hostname,ok):
                result=subprocess.run(["openssl","verify","-x509_strict","-purpose","sslserver","-verify_hostname",hostname,"-CAfile",str(ca),str(root/"issued/service.crt")],capture_output=True)
                self.assertEqual(result.returncode==0,ok,result.stderr)
            verify(root/"ca/ca.crt","approved.test",True)
            verify(root/"ca/ca.crt","unapproved.test",False)
            verify(root/"untrusted/ca.crt","approved.test",False)
            self.assertEqual(stat.S_IMODE((root/"ca/ca.key").stat().st_mode),0o600)
            self.assertEqual(stat.S_IMODE((root/"service/service.key").stat().st_mode),0o600)
            self.assertFalse((root/"issued/ca.key").exists())
            self.run_tool("issue",root/"ca",root/"service/service.csr",root/"bad","--purpose","server","--dns","*.test",ok=False)
if __name__=="__main__": unittest.main()
