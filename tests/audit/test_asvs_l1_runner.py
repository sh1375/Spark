import copy
import importlib.util
import pathlib
import tempfile
import unittest
import sys
import os

ROOT=pathlib.Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location("asvs_l1_offline",ROOT/"deploy/auth-policy/asvs_l1_offline.py")
runner=importlib.util.module_from_spec(spec);spec.loader.exec_module(runner)

class EvidenceGate(unittest.TestCase):
    def setUp(self):
        self.commit="a"*40
        self.manifest={"schema_version":1,"standard":"OWASP ASVS 5.0.0","level":1,"baseline":self.commit,
                       "requirements":[{"id":key,"title":"fixture","status":"PASS","scope_reason":"synthetic scope",
                                        "evidence":["synthetic/fixture"],"verified_at":"2026-12-25"} for key in sorted(runner.EXPECTED_IDS)]}
        self.steps=[{"name":name,"status":"PASS","exit_code":0} for name in sorted(runner.EXPECTED_STEPS)]

    def test_explicit_tap_and_official_nginx_path(self):
        self.assertIn("--test-reporter=tap",runner.NODE_AUDIT_ARGS)
        self.assertIn("/usr/sbin",runner.clean_environment()["PATH"].split(":"))
        prefix=runner.isolated_prefix(pathlib.Path("/synthetic/work"),pathlib.Path("/synthetic/nss"))
        self.assertIn("--unshare-all",prefix)
        self.assertIn("--clearenv",prefix)
        self.assertIn("/usr/local/bin:/usr/bin:/bin:/usr/sbin",prefix)

    def test_synthetic_nss_read_only_and_no_host_account_bind(self):
        with tempfile.TemporaryDirectory() as tmp:
            nss=pathlib.Path(tmp)/"nss"
            runner.create_synthetic_nss(nss)
            self.assertEqual(nss.stat().st_mode & 0o777,0o700)
            self.assertEqual(set(x.name for x in nss.iterdir()),set(runner.SYNTHETIC_NSS))
            self.assertEqual((nss/"passwd").read_text().splitlines(),[
                "root:x:0:0:Synthetic root:/home/synthetic:/usr/sbin/nologin",
                "nobody:x:65534:65534:Synthetic nobody:/nonexistent:/usr/sbin/nologin"])
            self.assertIn("nogroup:x:65534:",(nss/"group").read_text())
            self.assertIn("passwd: files",(nss/"nsswitch.conf").read_text())
            prefix=runner.isolated_prefix(pathlib.Path("/synthetic/work"),nss)
            for name in runner.SYNTHETIC_NSS:
                index=prefix.index("/etc/"+name)
                self.assertEqual(prefix[index-2:index+1],["--ro-bind",str(nss/name),"/etc/"+name])
                self.assertEqual(prefix.count("/etc/"+name),1)
            self.assertNotIn("/etc/shadow",prefix)
            self.assertIn("--unshare-all",prefix)
            self.assertIn("--clearenv",prefix)

    def test_exact_complete_fixture_can_pass(self):
        self.assertEqual(len(runner.EXPECTED_IDS),70)
        self.assertEqual(runner.gate(self.manifest,self.steps,self.commit),("PASS",[]))

    def test_incomplete_duplicate_and_unexpected_ids_are_invalid(self):
        for rows in (self.manifest["requirements"][:-1],
                     self.manifest["requirements"]+[self.manifest["requirements"][0]],
                     self.manifest["requirements"]+[dict(self.manifest["requirements"][0],id="v5.0.0-99.0.0")]):
            bad=dict(self.manifest,requirements=rows)
            self.assertEqual(runner.gate(bad,self.steps,self.commit)[0],"INVALID")

    def test_na_requires_scope_reason_evidence_and_date(self):
        for field,value in (("scope_reason",""),("evidence",[]),("verified_at",None)):
            bad=copy.deepcopy(self.manifest)
            bad["requirements"][0]["status"]="N/A"
            bad["requirements"][0][field]=value
            self.assertEqual(runner.gate(bad,self.steps,self.commit)[0],"INVALID")
        valid=copy.deepcopy(self.manifest)
        valid["requirements"][0]["status"]="N/A"
        self.assertEqual(runner.gate(valid,self.steps,self.commit)[0],"PASS")

    def test_pending_deferred_failure_and_stale_baseline_never_pass(self):
        for status in ("PENDING","DEFERRED","FAIL"):
            bad=copy.deepcopy(self.manifest)
            next(x for x in bad["requirements"] if x["id"]=="v5.0.0-12.2.1")["status"]=status
            self.assertNotEqual(runner.gate(bad,self.steps,self.commit)[0],"PASS")
        self.assertEqual(runner.gate(self.manifest,self.steps,"b"*40)[0],"PENDING")
        self.assertEqual(runner.gate(self.manifest,self.steps[:-1],self.commit)[0],"PENDING")

    def test_failed_or_skipped_suite_never_pass(self):
        for status in ("FAIL","PENDING","BLOCKED"):
            steps=copy.deepcopy(self.steps);steps[0]["status"]=status
            self.assertNotEqual(runner.gate(self.manifest,steps,self.commit)[0],"PASS")
        with tempfile.TemporaryDirectory() as tmp:
            out=pathlib.Path(tmp)
            step=runner.execute_step("synthetic-exit",[sys.executable,"-c","print('fixture failure'); raise SystemExit(7)"],out,{"PATH":os.environ.get("PATH","")},out,10)
            self.assertEqual(step["exit_code"],7);self.assertEqual(step["status"],"FAIL")
            self.assertIn("fixture failure",(out/step["log"]).read_text())
            self.assertEqual((out/step["log"]).stat().st_mode & 0o777,0o600)
            step=runner.execute_step("node-synthetic-tap",[sys.executable,"-c","print('# tests 2');print('# pass 1');print('# skipped 1')"],out,{"PATH":os.environ.get("PATH","")},out,10)
            self.assertEqual(step["status"],"PENDING")
            self.assertEqual(step["counts"],{"tests":2,"pass":1,"skipped":1})

if __name__=="__main__":
    unittest.main()
