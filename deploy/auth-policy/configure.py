"""Prepare a narrowly scoped Compose replacement. Does not recreate services."""
import json,os,stat,subprocess,sys
from pathlib import Path
import yaml

root=Path(sys.argv[1]).resolve()
out=Path(sys.argv[2]).resolve()
image=sys.argv[3] if len(sys.argv)>3 else None
original=root/"docker-compose.yml"
if not original.is_file() or original.is_symlink() or out.exists():
    raise SystemExit("Require regular compose input and a new candidate")
def rendered(path):
    raw=subprocess.check_output(["docker","compose","--project-directory",str(root),"-f",str(path),"config","--format","json"],cwd=root)
    return json.loads(raw)
before=rendered(original)
data=yaml.safe_load(original.read_text())
auth=data["services"]["auth"]
env=auth["environment"]
if not isinstance(env,dict): raise SystemExit("Unsupported environment representation")
effective=before["services"]["auth"]["environment"]
minimum=max(8,int(effective.get("GOTRUE_PASSWORD_MIN_LENGTH") or "6"))
# Existing composition restrictions are not silently changed.
if effective.get("GOTRUE_PASSWORD_REQUIRED_CHARACTERS"):
    raise SystemExit("Review existing composition policy first")
changes={"GOTRUE_PASSWORD_MIN_LENGTH":str(minimum),
         "GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD":"true"}
env.update(changes)
if image:
    if effective.get("SPARK_NATIVE_PASSWORD_CODE_ENABLED") == "true" or "-combined-" in str(before["services"]["auth"].get("image","")):
        raise SystemExit("Native generation-aware Auth is active; use a coordinated, reviewed upgrade instead of replacing its issuer")
    if image!="spark-gotrue:2.200.0-policy1":
        raise SystemExit("Require the reviewed native Spark policy image")
    subprocess.run(["docker","image","inspect",image],check=True,capture_output=True)
    auth["image"]=image
    auth["pull_policy"]="never"
fd=os.open(out,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,"w") as f: yaml.safe_dump(data,f,sort_keys=False,default_flow_style=False)
after=rendered(out)
def remove_intent(config):
    a=config["services"]["auth"]
    for k in changes: a["environment"].pop(k,None)
    if image:
        a.pop("image",None)
        a.pop("pull_policy",None)
if any(after["services"]["auth"]["environment"].get(k)!=v for k,v in changes.items()):
    raise SystemExit("Unexpected effective password policy")
if image and after["services"]["auth"]["image"]!=image:
    raise SystemExit("Unexpected image")
remove_intent(before);remove_intent(after)
if before!=after: raise SystemExit("Unrelated effective configuration changed")
print("COMPOSE_POLICY_PASS",minimum,"current-password-required","native" if image else "original-auth")
