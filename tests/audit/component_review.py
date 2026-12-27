#!/usr/bin/env python3
"""Offline source inventory and evidence-packet validation. No advisory/network calls."""
import argparse, datetime as dt, hashlib, json, pathlib, re, sys, urllib.parse

SCOPES=("npm-app","npm-worker","images","deno","host-os","scanner-engine-parser")
SEVERITIES={"critical":3,"known-exploited":3,"high":7,"medium":30,"low":90}
ROUTINE_DAYS={scope:30 if scope=="host-os" else 90 for scope in SCOPES}
STAMP=dt.timezone.utc

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def time(s):
    v=dt.datetime.fromisoformat(s.replace("Z","+00:00"))
    if v.tzinfo is None: raise ValueError("UTC timestamp required")
    return v.astimezone(STAMP)

def inventory(root):
    result={"format":"spark-component-source-inventory-v1","lockfiles":{},"edge_imports":[],"docker_sources":{}}
    for path in ("package-lock.json","worker/package-lock.json"):
        f=root/path
        data=json.loads(f.read_text(encoding="utf-8"))
        packages=data.get("packages")
        if not isinstance(packages,dict): raise ValueError(f"{path}: resolved package inventory missing")
        resolved=[]
        for key,entry in sorted(packages.items()):
            if not key: continue
            if not isinstance(entry,dict) or not entry.get("version"):
                raise ValueError(f"{path}: unresolved entry {key}")
            source=urllib.parse.urlsplit(entry.get("resolved") or "")
            if source.username or source.password or source.query or source.fragment: raise ValueError(f"{path}: registry URL includes potentially sensitive components")
            # Only origin metadata, never credentials/query strings in registry URLs.
            origin=(source.scheme+"://"+source.hostname+(":"+str(source.port) if source.port else "")) if source.scheme in ("https","http") and source.hostname else None
            resolved.append({"path":key,"name":entry.get("name") or key.rsplit("node_modules/",1)[-1],
                "version":entry["version"],"integrity":entry.get("integrity"),"dev":bool(entry.get("dev")),
                "registry_origin":origin,"trusted_registry_candidate":origin=="https://registry.npmjs.org" and bool(entry.get("integrity"))})
        result["lockfiles"][path]={"sha256":sha(f),"packages":resolved}
    # Explicit import specifiers are an input inventory, NOT proof of Deno's transitive resolution.
    for f in sorted((root/"supabase/functions").rglob("*.ts")):
        text=f.read_text(encoding="utf-8")
        specs=sorted(set(re.findall(r"""["']((?:npm:|jsr:)[^"'\s]+)["']""",text)))
        if specs: result["edge_imports"].append({"path":f.relative_to(root).as_posix(),"specifiers":specs})
    for path in ("worker/Dockerfile","deploy/auth-policy/Dockerfile","deploy/auth-policy/combined-candidate/Dockerfile","deploy/postgres-security/Dockerfile","deploy/document-scanner/Dockerfile"):
        f=root/path
        result["docker_sources"][path]={"sha256":sha(f),"image_declarations":[line.strip() for line in f.read_text(encoding="utf-8").splitlines() if re.match(r"^(FROM\s|ARG\s+(?:BASE|BUILD_IMAGE|RUNTIME_IMAGE)(?:=|\s|$))",line)]}
    scanner=root/"deploy/document-scanner/requirements.txt"
    result["scanner_requirements"]={"sha256":sha(scanner),"declarations":[line.strip() for line in scanner.read_text(encoding="utf-8").splitlines() if line.strip() and not line.lstrip().startswith("#")]}
    result["runtime_inventory_required"]=list(SCOPES[2:])
    return result

def verify(review_path,now):
    base=review_path.parent.resolve()
    data=json.loads(review_path.read_text(encoding="utf-8"))
    errors=[]; notices=[]
    def check_file(entry,label):
        try:
            path=(base/entry["path"]).resolve()
            if not path.is_relative_to(base) or not path.is_file() or sha(path)!=entry["sha256"]: raise ValueError()
        except (KeyError,TypeError,ValueError,OSError):
            errors.append(f"{label}: missing or mismatched evidence")
    def fresh(value,label):
        stamp=time(value)
        if stamp>now or now-stamp>dt.timedelta(days=7): errors.append(f"{label}: stale/invalid review")
    if data["format"]!="spark-component-review-v1": errors.append("invalid review format")
    if not re.fullmatch(r"[a-f0-9]{40}", data["revision"]): errors.append("exact commit required")
    fresh(data["reviewed_at"],"packet")
    if not isinstance(data.get("reviewer"),str) or not data["reviewer"].strip(): errors.append("named reviewer required")
    scopes=data["scopes"]
    if set(scopes)!=set(SCOPES): errors.append("missing or unexpected component scope")
    for scope in SCOPES:
        if scope not in scopes: continue
        x=scopes[scope]
        fresh(x["reviewed_at"],scope)
        check_file(x["inventory"],scope+" inventory")
        if not x.get("advisories"): errors.append(scope+" advisory snapshots missing")
        for a in x.get("advisories",[]):
            if not a.get("source"): errors.append(scope+" advisory source absent")
            fresh(a["snapshot_at"],scope+" advisory")
            check_file(a,scope+" advisory")
        if x.get("complete") is not True: errors.append(scope+" inventory/advisory match not reviewed")
        # Advisory freshness is not proof that ordinary maintenance is current.
        routine=x.get("routine_maintenance",{})
        check_file(routine.get("evidence",{}),scope+" routine maintenance")
        try:
            completed=time(routine["completed_at"])
            if completed>now or now-completed>dt.timedelta(days=ROUTINE_DAYS[scope]):
                errors.append(scope+" routine maintenance overdue/invalid")
            if routine.get("outcome") not in ("updated","verified_current"):
                errors.append(scope+" routine maintenance outcome missing")
        except (KeyError,ValueError,TypeError,AttributeError):
            errors.append(scope+" routine maintenance completion missing")
    seen=set()
    for issue in data["issues"]:
        identifier=(issue["scope"],issue["component"],issue["advisory"])
        if identifier in seen: errors.append("duplicate issue: "+str(identifier))
        seen.add(identifier)
        if issue["scope"] not in SCOPES or not issue.get("version") or not issue.get("owner"):
            errors.append("issue missing component scope/version/owner: "+str(identifier))
        discovered=time(issue["first_known_at"])
        if discovered>now: errors.append("future finding: "+str(identifier))
        level=issue["severity"]
        if level not in SEVERITIES:
            errors.append("unclassified issue: "+str(identifier)); continue
        deadline=discovered+dt.timedelta(days=SEVERITIES[level])
        status=issue["status"]
        if status=="fixed":
            check_file(issue["evidence"],"fix "+str(identifier))
            fixed=time(issue["fixed_at"])
            if not discovered<=fixed<=now: errors.append("invalid fix time: "+str(identifier))
            if fixed>deadline: notices.append("historical late fix: "+str(identifier))
            continue
        if status=="not_affected":
            check_file(issue["evidence"],"applicability "+str(identifier)); continue
        if status not in ("open","accepted_exception"): errors.append("unknown issue status: "+str(identifier)); continue
        if level in ("critical","known-exploited") and now>discovered+dt.timedelta(hours=24):
            check_file(issue.get("mitigation_evidence",{}),"critical containment "+str(identifier))
            try:
                mitigation=time(issue["mitigated_at"])
                if not discovered<=mitigation<=discovered+dt.timedelta(hours=24): errors.append("late critical containment: "+str(identifier))
            except (KeyError,ValueError,TypeError): errors.append("missing critical containment time: "+str(identifier))
        if status=="accepted_exception":
            ex=issue["exception"]
            if not all(ex.get(k) for k in ("risk_owner","approved_by","rationale","compensating_controls","remediation_plan")): errors.append("incomplete exception: "+str(identifier))
            if time(ex["expires_at"])<=now: errors.append("expired exception: "+str(identifier))
            check_file(ex["evidence"],"exception "+str(identifier))
            notices.append("risk exception (not ASVS credit): "+str(identifier))
        if now>deadline: errors.append("overdue unresolved finding: "+str(identifier))
    # Signatures explicitly manual/no age gate; engine/parser advisory scope remains mandatory.
    signature=data.get("scanner_signatures",{})
    if signature.get("policy")!="manual_no_age_limit" or not signature.get("version"):
        errors.append("scanner signature version/manual policy not recorded")
    check_file(signature.get("integrity_evidence",{}),"scanner signature integrity")
    return errors,notices

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest="cmd",required=True)
    inv=sub.add_parser("inventory"); inv.add_argument("output",type=pathlib.Path); inv.add_argument("--root",type=pathlib.Path,default=pathlib.Path.cwd())
    ver=sub.add_parser("verify"); ver.add_argument("packet",type=pathlib.Path)
    args=parser.parse_args()
    try:
        if args.cmd=="inventory":
            # Never overwrite an existing approved inventory.
            with args.output.open("x",encoding="utf-8") as f: json.dump(inventory(args.root),f,ensure_ascii=False,indent=2)
            print("SOURCE_INVENTORY_WRITTEN_RUNTIME_PROOF_REQUIRED"); return 0
        errors,notices=verify(args.packet,dt.datetime.now(STAMP))
        for msg in notices: print("NOTICE:",msg)
        for msg in errors: print("BLOCKED:",msg)
        print("BLOCKED" if errors else "EVIDENCE_PACKET_CHECK_PASS_NOT_ASVS_CERTIFICATION")
        return 2 if errors else 0
    except (OSError,ValueError,KeyError,TypeError,AttributeError) as error:
        print("BLOCKED: malformed/incomplete evidence:",type(error).__name__,file=sys.stderr)
        return 2

if __name__=="__main__": raise SystemExit(main())
