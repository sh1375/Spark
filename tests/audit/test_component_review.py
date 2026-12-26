import datetime as dt, json, pathlib, tempfile, unittest, sys
sys.path.insert(0,str(pathlib.Path(__file__).parent))
from component_review import SCOPES, sha, verify

class EvidenceGate(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=pathlib.Path(self.temp.name)
        self.now=dt.datetime(2026,12,25,tzinfo=dt.timezone.utc)
        self.evidence=self.root/"fixture.txt"; self.evidence.write_text("synthetic evidence")
        self.ref={"path":self.evidence.name,"sha256":sha(self.evidence)}
        self.packet=self.root/"review.json"
        stamp=self.now.isoformat()
        self.data={"format":"spark-component-review-v1","revision":"a"*40,"reviewer":"fixture",
          "reviewed_at":stamp,"scopes":{s:{"reviewed_at":stamp,"inventory":dict(self.ref),"complete":True,
                "routine_maintenance":{"completed_at":stamp,"outcome":"verified_current","evidence":dict(self.ref)},
                "advisories":[dict(self.ref,source="fixture official source",snapshot_at=stamp)]} for s in SCOPES},
          "issues":[],"scanner_signatures":{"policy":"manual_no_age_limit","version":"fixture-old-signature","integrity_evidence":dict(self.ref)}}
    def tearDown(self): self.temp.cleanup()
    def result(self):
        self.packet.write_text(json.dumps(self.data))
        return verify(self.packet,self.now)
    def finding(self,severity="high",days=8):
        return {"scope":"npm-app","component":"fixture","advisory":"FIXTURE-1","version":"1.0","owner":"fixture",
                "severity":severity,"first_known_at":(self.now-dt.timedelta(days=days)).isoformat(),"status":"open"}
    def test_complete_packet_is_only_evidence_check_and_manual_age_is_not_blocked(self):
        self.assertEqual(self.result()[0],[])
    def test_overdue_open_is_blocked(self):
        self.data["issues"]=[self.finding()]
        self.assertTrue(any("overdue" in e for e in self.result()[0]))
    def test_exception_is_not_asvs_credit(self):
        finding=self.finding(); finding.update(status="accepted_exception",exception={
          "risk_owner":"a","approved_by":"b","rationale":"fixture","compensating_controls":"fixture","remediation_plan":"fixture",
          "expires_at":(self.now+dt.timedelta(days=7)).isoformat(),"evidence":self.ref})
        self.data["issues"]=[finding]; errors,notes=self.result()
        self.assertTrue(any("overdue" in e for e in errors))
        self.assertTrue(any("not ASVS credit" in n for n in notes))
    def test_missing_scope_or_tampered_inventory_blocked(self):
        del self.data["scopes"]["deno"]
        self.evidence.write_text("tampered")
        errors,_=self.result()
        self.assertTrue(any("scope" in e for e in errors)); self.assertTrue(any("mismatched" in e for e in errors))
    def test_unknown_and_stale_blocked(self):
        self.data["issues"]=[self.finding("unknown")]
        self.data["scopes"]["images"]["reviewed_at"]=(self.now-dt.timedelta(days=8)).isoformat()
        errors,_=self.result(); self.assertTrue(any("unclassified" in e for e in errors)); self.assertTrue(any("stale" in e for e in errors))
    def test_routine_maintenance_cannot_be_substituted_by_fresh_review(self):
        for scope,days in (("host-os",31),("npm-app",91)):
            self.data["scopes"][scope]["routine_maintenance"]["completed_at"]=(self.now-dt.timedelta(days=days)).isoformat()
        errors,_=self.result()
        self.assertTrue(any("host-os routine maintenance overdue" in e for e in errors))
        self.assertTrue(any("npm-app routine maintenance overdue" in e for e in errors))
    def test_missing_routine_evidence_blocked(self):
        del self.data["scopes"]["deno"]["routine_maintenance"]
        errors,_=self.result()
        self.assertTrue(any("deno routine maintenance" in e for e in errors))
    def test_critical_containment(self):
        self.data["issues"]=[self.finding("critical",days=2)]
        errors,_=self.result(); self.assertTrue(any("critical containment" in e for e in errors))
if __name__=="__main__": unittest.main()
