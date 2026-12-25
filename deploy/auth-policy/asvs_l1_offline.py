#!/usr/bin/env python3
"""Offline source acceptance; never a production probe or automatic ASVS certification."""
from __future__ import annotations
import argparse
from collections import Counter
import datetime as dt
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

EXPECTED_IDS = frozenset(["v5.0.0-1.2.1","v5.0.0-1.2.2","v5.0.0-1.2.3","v5.0.0-1.2.4","v5.0.0-1.2.5","v5.0.0-1.3.1","v5.0.0-1.3.2","v5.0.0-1.5.1","v5.0.0-2.1.1","v5.0.0-2.2.1","v5.0.0-2.2.2","v5.0.0-2.3.1","v5.0.0-3.2.1","v5.0.0-3.2.2","v5.0.0-3.3.1","v5.0.0-3.4.1","v5.0.0-3.4.2","v5.0.0-3.5.1","v5.0.0-3.5.2","v5.0.0-3.5.3","v5.0.0-4.1.1","v5.0.0-4.4.1","v5.0.0-5.2.1","v5.0.0-5.2.2","v5.0.0-5.3.1","v5.0.0-5.3.2","v5.0.0-6.1.1","v5.0.0-6.2.1","v5.0.0-6.2.2","v5.0.0-6.2.3","v5.0.0-6.2.4","v5.0.0-6.2.5","v5.0.0-6.2.6","v5.0.0-6.2.7","v5.0.0-6.2.8","v5.0.0-6.3.1","v5.0.0-6.3.2","v5.0.0-6.4.1","v5.0.0-6.4.2","v5.0.0-7.2.1","v5.0.0-7.2.2","v5.0.0-7.2.3","v5.0.0-7.2.4","v5.0.0-7.4.1","v5.0.0-7.4.2","v5.0.0-8.1.1","v5.0.0-8.2.1","v5.0.0-8.2.2","v5.0.0-8.3.1","v5.0.0-9.1.1","v5.0.0-9.1.2","v5.0.0-9.1.3","v5.0.0-9.2.1","v5.0.0-10.4.1","v5.0.0-10.4.2","v5.0.0-10.4.3","v5.0.0-10.4.4","v5.0.0-10.4.5","v5.0.0-11.3.1","v5.0.0-11.3.2","v5.0.0-11.4.1","v5.0.0-12.1.1","v5.0.0-12.2.1","v5.0.0-12.2.2","v5.0.0-13.4.1","v5.0.0-14.2.1","v5.0.0-14.3.1","v5.0.0-15.1.1","v5.0.0-15.2.1","v5.0.0-15.3.1"])
STATUSES = {"PASS", "FAIL", "PENDING", "DEFERRED", "N/A"}
OFFLINE_PATH = "/usr/local/bin:/usr/bin:/bin:/usr/sbin"
NODE_AUDIT_ARGS = ["node","--import","tsx","--test","--test-reporter=tap"]
NODE_TESTS = [
  "tests/audit/accessDenialAudit.test.ts",
  "tests/audit/adminDenials.test.ts",
  "tests/audit/adminProvisioning.test.mjs",
  "tests/audit/asvsAdditionalMethodBoundaries.test.mjs",
  "tests/audit/asvsAdditionalNavigationUrl.test.mjs",
  "tests/audit/asvsConfidentialPreview.test.mjs",
  "tests/audit/asvsDataMinimization.test.mjs",
  "tests/audit/asvsFinalReadModels.test.mjs",
  "tests/audit/asvsL1.test.mjs",
  "tests/audit/asvsMonitorPreview.test.mjs",
  "tests/audit/asvsMutationProjections.test.mjs",
  "tests/audit/asvsNavigationUrl.test.mjs",
  "tests/audit/asvsPasswordAndUrl.test.mjs",
  "tests/audit/asvsProviderCredentials.test.mjs",
  "tests/audit/asvsRahyabSecrets.test.mjs",
  "tests/audit/asvsReadModels.test.mjs",
  "tests/audit/asvsRemainingProjections.test.mjs",
  "tests/audit/asvsRestorePreview.test.mjs",
  "tests/audit/asvsSensitiveMethods.test.mjs",
  "tests/audit/asvsTelegramUrls.test.mjs",
  "tests/audit/attachmentCleanupAuthorization.test.mjs",
  "tests/audit/attachmentStorageFailure.test.mjs",
  "tests/audit/audit-18.test.esbuild.mjs",
  "tests/audit/audit-22.test.esbuild.mjs",
  "tests/audit/audit-remaining.test.mjs",
  "tests/audit/businessAttachmentAdmission.test.ts",
  "tests/audit/edgeAuthorizationBoundaries.test.mjs",
  "tests/audit/eventCenter.test.ts",
  "tests/audit/eventCenterDeployment.test.mjs",
  "tests/audit/eventCenterPresentation.test.ts",
  "tests/audit/eventClientContext.test.ts",
  "tests/audit/eventClientHeaders.test.mjs",
  "tests/audit/fileAdmissionBoundaries.test.ts",
  "tests/audit/fileResourceLimits.test.ts",
  "tests/audit/messengerLogRedaction.test.mjs",
  "tests/audit/minutesAttachmentUrl.test.mjs",
  "tests/audit/portalAssetAdmission.test.ts",
  "tests/audit/pushDeliverySafety.test.mjs",
  "tests/audit/spreadsheetDependencyCompatibility.test.mjs",
  "tests/audit/taskAttachmentUrl.test.mjs",
  "tests/audit/universalRuntime.test.mjs",
  "tests/audit/webhookAuthorization.test.mjs",
  "tests/auth/canonicalMfaReadContract.test.mjs",
  "tests/auth/sessionBoundary.test.ts",
  "tests/auth/sessionLogoutScope.test.ts",
  "tests/auth/sessionNotificationBoundary.test.ts",
  "tests/bale/linkConnection.test.ts",
  "tests/bale/webhookConnection.test.ts",
  "tests/notifications/browserNotificationBridge.test.ts",
  "tests/notifications/browserNotificationWorker.test.ts",
  "tests/notifications/browserPushSubject.test.ts",
  "tests/phase5/phase5PhoneOtpGatewayFlow.test.ts",
  "tests/realtime/liveData.test.ts",
  "tests/realtime/liveDataReaders.test.ts"
]
PYTHON_TESTS = [
    ("wss-parser", "deploy/realtime-guard/test_route.py"),
    ("studio-username", "deploy/spark-cli/tests/test_studio_username_policy.py"),
    ("studio-basic-cookie", "deploy/spark-cli/tests/test_studio_cookie_boundary.py"),
    ("file-context", "tests/audit/fileContextBoundary.test.py"),
    ("browser-cors", "tests/audit/browserCorsBoundary.test.py"),
    ("runner-contract", "tests/audit/test_asvs_l1_runner.py"),
]
EXPECTED_STEPS = frozenset(["sandbox-preflight","node-audit","build-typescript","build-vite",*(name for name,_ in PYTHON_TESTS)])
ROOT = Path(__file__).resolve().parents[2]
MANIFEST_PATH = ROOT / "docs/security/asvs-v5.0.0-l1-evidence.json"

def validate_manifest(data):
    errors = []
    if not isinstance(data, dict):
        return ["manifest must be an object"]
    if data.get("schema_version") != 1 or data.get("standard") != "OWASP ASVS 5.0.0" or data.get("level") != 1:
        errors.append("invalid schema, standard or level")
    if not re.fullmatch(r"[a-f0-9]{40}", str(data.get("baseline", ""))):
        errors.append("baseline must be exact commit SHA")
    rows = data.get("requirements")
    if not isinstance(rows, list):
        return errors + ["requirements must be a list"]
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            errors.append("invalid requirement row")
            continue
        key = row.get("id")
        if not isinstance(key, str):
            errors.append("requirement ID must be a string")
            continue
        if key in seen:
            errors.append("duplicate ID: " + key)
        seen.add(key)
        if key not in EXPECTED_IDS:
            errors.append("unexpected ID: " + key)
        status = row.get("status")
        if not isinstance(status, str) or status not in STATUSES:
            errors.append("invalid status: " + key)
        if not isinstance(row.get("title"), str) or not row["title"].strip():
            errors.append("missing title: " + key)
        if not isinstance(row.get("scope_reason"), str) or not row["scope_reason"].strip():
            errors.append("missing scope reason: " + key)
        evidence = row.get("evidence")
        if not isinstance(evidence, list) or not all(isinstance(item,str) and item.strip() for item in evidence):
            errors.append("invalid evidence list: " + key)
        elif status in ("PASS","N/A") and not evidence:
            errors.append("accepted status requires evidence: " + key)
        if status in ("PASS","N/A"):
            try:
                dt.date.fromisoformat(row.get("verified_at") or "")
            except (TypeError, ValueError):
                errors.append("accepted status requires a verification date: " + key)
    errors.extend("missing ID: "+key for key in sorted(EXPECTED_IDS-seen))
    return errors

def gate(manifest, steps, commit):
    errors = validate_manifest(manifest)
    if errors:
        return "INVALID", errors
    # Evidence is tied to a release. Code test success cannot transfer a PASS
    # from a prior release to a different release without a recorded review.
    if manifest["baseline"] != commit:
        errors.append("evidence manifest is for another commit; review scope/evidence")
    if any(row["status"] == "FAIL" for row in manifest["requirements"]) or any(step["status"] == "FAIL" for step in steps):
        return "FAIL", errors
    names=[step.get("name") for step in steps]
    if set(names)!=EXPECTED_STEPS or len(names)!=len(EXPECTED_STEPS):
        errors.append("required test/build suite is incomplete or contains duplicate steps")
    if errors or not steps or any(step["status"] != "PASS" or step.get("exit_code") != 0 for step in steps):
        return "PENDING", errors
    if any(row["status"] not in ("PASS","N/A") for row in manifest["requirements"]):
        return "PENDING", errors
    return "PASS", errors

def private_write(path, data):
    with open(path, "x", opener=lambda name, flags: os.open(name,flags,0o600), encoding="utf-8") as handle:
        handle.write(data)

def execute_step(name, argv, cwd, env, outdir, timeout=600):
    log = outdir / (name+".log")
    start = time.monotonic()
    status, code, error = "BLOCKED", None, None
    with open(log,"xb",opener=lambda name,flags: os.open(name,flags,0o600)) as stream:
        try:
            proc = subprocess.Popen(argv,cwd=cwd,env=env,stdout=stream,
                                    stderr=subprocess.STDOUT,start_new_session=True)
            try:
                code = proc.wait(timeout=timeout)
                status = "PASS" if code==0 else "FAIL"
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                code = proc.wait()
                error = "timeout"
        except OSError as exc:
            error = type(exc).__name__
    # Read only local isolated test logs; no credentials or arbitrary log
    # contents are copied into the summary. TAP and unittest skips are pending.
    counts = {}
    text = log.read_text(encoding="utf-8",errors="replace")
    if name.startswith("node-"):
        for key in ("tests","pass","fail","skipped","todo","cancelled"):
            found = re.findall(r"(?m)^# "+key+r" (\d+)\s*$",text)
            if found: counts[key] = int(found[-1])
        if status=="PASS" and (not counts.get("tests") or any(counts.get(k,0) for k in ("skipped","todo","cancelled"))):
            status = "PENDING"
    else:
        skipped=re.findall(r"skipped=(\d+)",text)
        if skipped and int(skipped[-1]): counts["skipped"]=int(skipped[-1]); status="PENDING" if status=="PASS" else status
    return {"name":name,"status":status,"exit_code":code,"elapsed_seconds":round(time.monotonic()-start,2),
            "log":log.name,"counts":counts,"error":error}

SYNTHETIC_NSS = {
    "passwd": "root:x:0:0:Synthetic root:/home/synthetic:/usr/sbin/nologin\nnobody:x:65534:65534:Synthetic nobody:/nonexistent:/usr/sbin/nologin\n",
    "group": "root:x:0:\nnogroup:x:65534:\nnobody:x:65534:\n",
    "nsswitch.conf": "passwd: files\ngroup: files\nshadow: files\nhosts: files\nnetworks: files\nservices: files\n",
}

def create_synthetic_nss(directory):
    directory.mkdir(mode=0o700,exist_ok=False)
    for name,value in SYNTHETIC_NSS.items():
        path=directory/name
        private_write(path,value)
        # Fixed, non-secret identities only; readable by an isolated worker.
        path.chmod(0o644)

def isolated_prefix(work, nss, unprivileged=False):
    # No host root bind, home, Docker socket, database sockets, /etc/spark,
    # credentials or host network. A dedicated network namespace may have
    # loopback for local synthetic fixtures only. No fallback to host execution.
    args=["bwrap","--unshare-all","--die-with-parent","--new-session",
          "--ro-bind","/usr","/usr","--proc","/proc","--dev","/dev",
          "--tmpfs","/tmp","--dir","/home","--dir","/home/synthetic",
          "--dir","/etc","--bind",str(work),"/work",
          "--chdir","/work"]
    if unprivileged:
        # Keep network/filesystem isolation; run synthetic nginx as a mapped
        # non-root uid so it need not chown to an unmapped worker identity.
        args[2:2]=["--uid","65534","--gid","65534"]
    for path in ("/bin","/sbin","/lib","/lib64","/etc/ld.so.cache"):
        if Path(path).exists():
            args.extend(["--ro-bind",path,path])
    # Debian/Ubuntu awk points through /etc/alternatives. Link only to the
    # trusted resolved system executable, not the host alternatives directory.
    awk=shutil.which("awk",path=OFFLINE_PATH)
    if awk and Path(awk).is_symlink() and os.readlink(awk)=="/etc/alternatives/awk":
        resolved=Path(awk).resolve(strict=True)
        if not str(resolved).startswith("/usr/") or not resolved.is_file():
            raise RuntimeError("unexpected awk system executable")
        args.extend(["--dir","/etc/alternatives","--symlink",str(resolved),"/etc/alternatives/awk"])
    # Synthetic local identity lookups for nginx, never host account records.
    for name in SYNTHETIC_NSS:
        args.extend(["--ro-bind",str(nss/name),"/etc/"+name])
    args.extend(["--clearenv","--setenv","PATH",OFFLINE_PATH,
                 "--setenv","HOME","/home/synthetic","--setenv","TMPDIR","/tmp",
                 "--setenv","CI","1","--setenv","VITE_SUPABASE_URL","https://spark.invalid",
                 "--setenv","VITE_SUPABASE_ANON_KEY","synthetic-offline-fixture",
                 "--setenv","PYTHONDONTWRITEBYTECODE","1","--"])
    return args

def clean_environment():
    return {"PATH":OFFLINE_PATH,"LANG":"C.UTF-8","LC_ALL":"C.UTF-8",
            "GIT_CONFIG_NOSYSTEM":"1","GIT_CONFIG_GLOBAL":"/dev/null","GIT_TERMINAL_PROMPT":"0"}

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out",type=Path,required=True,help="new private report directory")
    parser.add_argument("--manifest",type=Path,default=MANIFEST_PATH)
    args=parser.parse_args()
    args.out.mkdir(mode=0o700,parents=False,exist_ok=False)
    out=args.out.resolve()
    os.umask(0o077)
    env=clean_environment()
    commit="UNKNOWN"; manifest={}; steps=[]; blocker=None
    started=dt.datetime.now(dt.timezone.utc).isoformat()
    try:
        manifest=json.loads(args.manifest.read_text(encoding="utf-8"))
        issues=validate_manifest(manifest)
        if issues: raise RuntimeError("invalid evidence manifest")
        commit=subprocess.check_output(["git","rev-parse","HEAD"],cwd=ROOT,env=env,text=True).strip()
        dirty=subprocess.check_output(["git","status","--porcelain","--untracked-files=no"],cwd=ROOT,env=env,text=True)
        if dirty.strip(): raise RuntimeError("tracked checkout changes; commit exact candidate first")
        if not shutil.which("bwrap",path=env["PATH"]): raise RuntimeError("bubblewrap unavailable; no unsafe fallback")
        deps=ROOT/"node_modules"
        if not (deps/"tsx").exists() or not (deps/"vite").exists(): raise RuntimeError("preinstalled offline dependencies missing")
        with tempfile.TemporaryDirectory(prefix="spark-asvs-source-") as directory:
            work=Path(directory)/"source";work.mkdir()
            # Stage tracked code only. Never copy real .env files, private home,
            # logs, .git metadata, database files or untracked deployment assets.
            archive=Path(directory)/"source.tar"
            with archive.open("wb") as stream:
                subprocess.run(["git","archive","--format=tar",commit],cwd=ROOT,env=env,stdout=stream,check=True)
            subprocess.run(["tar","-xf",str(archive),"-C",str(work)],env=env,check=True)
            for path in work.rglob("*"):
                if path.name==".env" or path.name.startswith(".env."):
                    raise RuntimeError("tracked environment file found; refuse test staging")
            # Private copy allows Vite/tsx to create caches without changing
            # original dependencies. Reflinks are used where supported.
            subprocess.run(["cp","-a","--reflink=auto",str(deps),str(work/"node_modules")],env=env,check=True)
            nss=Path(directory)/'synthetic-nss';create_synthetic_nss(nss)
            prefix=isolated_prefix(work,nss)
            preflight=execute_step("sandbox-preflight",prefix+["python3","-B","-c","import os,pwd,grp; assert pwd.getpwnam('nobody').pw_uid == 65534; assert grp.getgrnam('nogroup').gr_gid == 65534; assert not os.path.exists('/var/run/docker.sock'); assert not os.path.exists('/etc/spark'); assert {line.split(':',1)[0].strip() for line in open('/proc/net/dev').read().splitlines()[2:]} <= {'lo'}"],ROOT,env,out,30)
            steps.append(preflight)
            if preflight["status"]!="PASS": raise RuntimeError("isolated sandbox readiness failed")
            commands=[("node-audit",[*NODE_AUDIT_ARGS,*NODE_TESTS])]
            for name,path in PYTHON_TESTS:
                commands.append((name,["python3","-B",path]))
            # Project build contract is tsc && vite. Record both independently
            # even if tsc fails, so a successful bundle never hides type errors.
            commands.extend([("build-typescript",["node","node_modules/typescript/bin/tsc"]),
                             ("build-vite",["node","node_modules/vite/bin/vite.js","build"])])
            for name,cmd in commands:
                case_prefix=isolated_prefix(work,nss,unprivileged=True) if name in ("studio-basic-cookie","browser-cors") else prefix
                steps.append(execute_step(name,case_prefix+cmd,ROOT,env,out))
    except (OSError,ValueError,RuntimeError,subprocess.CalledProcessError) as exc:
        blocker = str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__
        steps.append({"name":"runner-readiness","status":"BLOCKED","exit_code":None,"error":blocker})
    result, errors=gate(manifest,steps,commit)
    rows=manifest.get("requirements",[]) if isinstance(manifest,dict) else []
    if not isinstance(rows,list): rows=[]
    report={"standard":"OWASP ASVS 5.0.0","level":1,"commit":commit,"started_at":started,
            "finished_at":dt.datetime.now(dt.timezone.utc).isoformat(),
            "scope":"offline tracked source, preinstalled dependencies, synthetic fixtures only; no deployed verification",
            "gate":result,"validation_errors":errors,"blocker":blocker,
            "requirements_by_status":dict(Counter(row.get("status","INVALID") for row in rows if isinstance(row,dict) and isinstance(row.get("status"),str))),
            "requirements":rows,"steps":steps}
    private_write(out/"report.json", json.dumps(report,indent=2,ensure_ascii=False)+"\n")
    summary=["ASVS L1 gate: "+result,"Commit: "+commit,"Evidence statuses: "+str(report["requirements_by_status"])]
    summary.extend(f"{step['name']}: {step['status']} exit={step.get('exit_code')} {step.get('counts',{})}" for step in steps)
    summary.extend(errors)
    if blocker: summary.append("Blocked: "+blocker)
    private_write(out/"summary.txt","\n".join(summary)+"\n")
    print("\n".join(summary))
    return 0 if result=="PASS" else 1

if __name__=="__main__":
    sys.exit(main())
