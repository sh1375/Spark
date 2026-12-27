#!/usr/bin/env python3
"""Approved Mobinet metadata/schema subset only; never execute application SQL.
Run locally on shahrbank with exact verified production DB container argument.
No rows, credentials, role globals, native Auth tables or ledger are exported.
"""
import json, os, re, socket, subprocess, sys, tempfile, pathlib, hashlib, shutil
ROOTS=("get_phone_auth_config","get_public_auth_config","get_public_login_methods",
"consume_password_login_rate_limit_v1","resolve_phone_password_login_v1","record_auth_failure",
"authorize_password_gateway_session_v1","register_session_security_state_v2",
"record_session_connection_service_v1","record_my_login_connection_v1",
"get_my_app_bootstrap_v1","record_my_session_connection_v1","spark_session_is_live_v1")
SAFE_SCHEMA={"public","private","auth"}
SAFE_ROLES={"dashboard_user","postgres","supabase_auth_admin","supabase_admin","authenticator","anon","authenticated","service_role","supabase_storage_admin","supabase_functions_admin"}
NATIVE_REL={"users","sessions","refresh_tokens","identities","mfa_factors","mfa_challenges","mfa_amr_claims","audit_log_entries","instances","schema_migrations","flow_state","one_time_tokens","sso_providers","sso_domains","saml_providers","saml_relay_states"}
def fail(label): raise SystemExit("REFUSED: "+label)
def run(cmd,input=None):
    p=subprocess.run(cmd,input=input,stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False)
    if p.returncode:fail("command error; no contents printed")
    return p.stdout
def q(s):return "'"+s.replace("'","''")+"'"
def ident(s):return '"'+s.replace('"','""')+'"'
def qualified(s,n):return ident(s)+"."+ident(n)
def scan(text):
    # Fail closed on obvious credential-bearing literals, URI userinfo, private
    # keys, JWTs, secret assignments, unsafe foreign/replication/event objects.
    tests=[
      r"(?i)postgres(?:ql)?://|(?:https?|amqp|redis)://[^/\s'\"@]+:[^/\s'\"@]+@",
      r"-----BEGIN [A-Z ]*PRIVATE KEY-----",
      r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b",
      r"(?i)\b(?:sk_live_|sk_test_|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{12,}\b",
      r"(?i)\b(?:password|passwd|secret|pepper|api_key|access_token|refresh_token|private_key|client_secret)\b\s*(?::=|=|=>|DEFAULT)\s*'[^']+'",
      r"(?im)^\s*.*\b(?:password|passwd|secret|pepper|api_key|access_token|refresh_token|private_key|client_secret)\b.*\bDEFAULT\s+'[^']+'",
      r"(?im)^\s*(?:CREATE|ALTER)\s+(?:FOREIGN|SERVER|USER MAPPING|EVENT TRIGGER|SUBSCRIPTION|PUBLICATION|DATABASE)\b",
    ]
    if any(re.search(p,text) for p in tests):fail("suspicious DDL literal/object; local manual review required; no value emitted")
def refs(text):
    # Remove SQL comments/declaration header, then distinguish a callable
    # from a relation. Do not treat arbitrary identifiers, aliases, strings or
    # unqualified builtin calls as app function dependencies.
    text=re.sub(r"(?s)/\*.*?\*/","",text)
    text=re.sub(r"(?m)^\s*--.*$","",text)
    text=re.sub(r"(?im)^\s*CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION[^\n]*","",text,count=1)
    result={(s.lower(),n.lower(),"f") for s,n in re.findall(r'(?i)"?(public|private|auth)"?\s*\.\s*"?([a-z_][a-z_0-9]*)"?\s*\(',text)}
    for s,n in re.findall(r'(?i)\b(?:FROM|JOIN|UPDATE|INTO|REFERENCES|ON|TABLE)\s+"?(public|private|auth)"?\s*\.\s*"?([a-z_][a-z_0-9]*)"?',text):
        result.add((s.lower(),n.lower(),"r"))
    for s,n in re.findall(r'(?i)"?(public|private|auth)"?\s*\.\s*"?([a-z_][a-z_0-9]*)"?\s*%ROWTYPE',text):
        result.add((s.lower(),n.lower(),"r"))
    # Table references in unqualified SQL are possible; lookup only relation
    # names, never overloaded app functions by generic identifier matching.
    for n in re.findall(r'(?i)\b(?:FROM|JOIN|UPDATE|INTO|REFERENCES)\s+"?([a-z_][a-z_0-9]*)"?(?![a-z_0-9.]|\s*\()',text):
        result.update((s,n.lower(),"r") for s in ("public","private"))
    return result
def main():
    if socket.gethostname().split(".")[0]!="shahrbank":fail("wrong host")
    if len(sys.argv) not in (2,3,4) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]+",sys.argv[1]):fail("exact verified DB container required")
    mode=sys.argv[2] if len(sys.argv)>=3 else "--inventory"
    scope=sys.argv[3] if len(sys.argv)==4 else "gateway"
    if mode not in ("--inventory","--extract") or scope != "gateway":fail("direct gateway fixture only")
    roots=ROOTS[:10] if scope=="gateway" else ROOTS
    source=run(["docker","inspect","-f","{{.Id}}",sys.argv[1]]).decode().strip()
    if run(["docker","inspect","-f","{{.State.Running}}",source]).decode().strip()!="true":fail("DB not running")
    os.umask(0o077)
    work=pathlib.Path(tempfile.mkdtemp(prefix="spark-approved-schema-",dir="/tmp"))
    try:
        # All database commands use read-only transaction defaults and pg_catalog
        # only; pg_dump --schema-only also takes its own read-only snapshot.
        def sql(query):
            raw=run(["docker","exec","-e","PGOPTIONS=-c default_transaction_read_only=on -c search_path=",
                     source,"psql","-X","-qAt","-U","postgres","-d","postgres","-v","ON_ERROR_STOP=1","-c",query])
            return json.loads(raw.decode() or "[]")
        # Catalog object names/OIDs only. No application values.
        catalog=sql("""SELECT COALESCE(json_agg(x),'[]'::json) FROM (
        SELECT 'f' k,n.nspname s,p.proname n,p.oid o FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
           WHERE n.nspname IN ('public','private','auth') AND p.prokind='f'
        UNION ALL SELECT 'r',n.nspname,c.relname,c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname IN ('public','private','auth') AND c.relkind IN ('r','p','v','m','f')
        )x""")
        index={}
        for obj in catalog:index.setdefault((obj["s"],obj["n"]),[]).append(obj)
        pending=[]
        for n in roots:
            entries=[o for o in index.get(("public",n),[]) if o["k"]=="f"]
            if not entries:fail("missing required RPC "+n)
            pending += [{**e,"root":n,"via":"root"} for e in entries]
        # Native helpers are catalog definitions, not native tables.
        for n in ("uid","jwt","role"):
            pending += [{**o,"root":"native-helper","via":"root"} for o in index.get(("auth",n),[]) if o["k"]=="f"]
        pending += [{**o,"root":"gateway-direct-table","via":"root"} for o in index.get(("public","profiles"),[]) if o["k"]=="r"]
        pending += [{**o,"root":"gateway-direct-table","via":"root"} for o in index.get(("public","auth_security_settings"),[]) if o["k"]=="r"]
        done=set(); funcs=[]; tables=[]; metadata=[]; acl_issues=[]; counts={}; inventory=[]; ambiguous=[]
        def acl_issue(entry):
            if entry not in acl_issues:
                acl_issues.append(entry)
                print('ACL_METADATA_REVIEW '+json.dumps(dict(zip(('kind','signature','operation','grantee_or_owner','grantor','privilege'),entry))),flush=True)
        while pending:
            obj=pending.pop(); key=(obj["k"],obj["o"])
            if key in done:continue
            done.add(key)
            if len(done)>40:
                print("CLOSURE_BUDGET "+json.dumps(counts),flush=True)
                fail("dependency closure exceeds narrow approved budget")
            s,n,o=obj["s"],obj["n"],int(obj["o"])
            root=obj["root"]; counts[root]=counts.get(root,0)+1
            inventory.append({"kind":obj["k"],"name":s+"."+n,"root":root,"via":obj["via"]})
            if mode=="--inventory": print("DEPENDENCY_METADATA "+json.dumps(inventory[-1]),flush=True)
            if s=="auth" and obj["k"]=="r":
                if n not in NATIVE_REL:fail("non-native auth relation must be separately reviewed "+n)
                continue
            if s=="auth" and obj["k"]=="f":
                if n not in ("uid","jwt","role"):fail("nonstandard native Auth function requires review "+n)
                continue # Native helpers are supplied by fixture Supabase, never exported.
            if obj["k"]=="f":
                data=sql(f"""SELECT json_build_object('def',pg_get_functiondef(p.oid),
                'signature',format('%I.%I(%s)',n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)),
                'owner',pg_get_userbyid(p.proowner),
                'acl',COALESCE((SELECT json_agg(json_build_object('grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'priv',a.privilege_type,'grantable',a.is_grantable)) FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner)))a),'[]'::json),
                'types',COALESCE((SELECT json_agg(DISTINCT tn.nspname||'.'||t.typname) FROM pg_type t JOIN pg_namespace tn ON tn.oid=t.typnamespace WHERE (t.oid=p.prorettype OR t.oid=ANY(p.proargtypes::oid[])) AND tn.nspname IN ('public','private') AND t.typrelid=0),'[]'::json),
                'path',p.proconfig) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.oid={o}""")
                body=data["def"];scan(body)
                if mode=="--inventory":print("FUNCTION_METADATA "+json.dumps({"signature":data["signature"],"owner":data["owner"],"root":root,"via":obj["via"]}),flush=True)
                if data["types"]:fail("custom function types require exact schema review: "+",".join(data["types"]))
                if data["owner"] not in SAFE_ROLES:acl_issue(("function",data["signature"],"owner",data["owner"],"",""))
                for a in data["acl"]:
                    if a["grantor"]!=data["owner"] or a["grantee"] not in SAFE_ROLES|{"PUBLIC"} or a["priv"]!="EXECUTE":
                        acl_issue(("function",data["signature"],"grant",a["grantee"],a["grantor"],a["priv"]))
                # Dynamic execution can conceal dependencies; only manual review
                # of the specific exact body can establish the closure.
                if re.search(r"(?im)\bEXECUTE\s+(?:format\s*\(|[^;]+?\|\|)",body):
                    fail("dynamic SQL dependency requires local review "+data["signature"])
                fsql=body.rstrip().rstrip(";")+";\nALTER FUNCTION "+data["signature"]+" OWNER TO "+ident(data["owner"])+";\n"
                fsql+="REVOKE ALL ON FUNCTION "+data["signature"]+" FROM PUBLIC;\n"
                for role in sorted(SAFE_ROLES):
                    fsql+="REVOKE ALL ON FUNCTION "+data["signature"]+" FROM "+ident(role)+";\n"
                for a in data["acl"]:
                    role="PUBLIC" if a["grantee"]=="PUBLIC" else ident(a["grantee"])
                    fsql+="GRANT EXECUTE ON FUNCTION "+data["signature"]+" TO "+role+(" WITH GRANT OPTION" if a["grantable"] else "")+";\n"
                funcs.append((data["signature"],fsql))
                metadata.append(["function",data["signature"],data["owner"],hashlib.sha256(body.encode()).hexdigest()])
                names=refs(body)

            else:
                data=sql(f"""SELECT json_build_object('kind',c.relkind,'owner',pg_get_userbyid(c.relowner),
                'text',COALESCE((SELECT string_agg(x,E'\\n') FROM (
                    SELECT pg_get_constraintdef(oid) x FROM pg_constraint WHERE conrelid=c.oid
                    UNION ALL SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal
                    UNION ALL SELECT coalesce(pg_get_expr(polqual,polrelid),'')||' '||coalesce(pg_get_expr(polwithcheck,polrelid),'') FROM pg_policy WHERE polrelid=c.oid
                    UNION ALL SELECT pg_get_expr(adbin,adrelid) FROM pg_attrdef WHERE adrelid=c.oid
                    UNION ALL SELECT pg_get_indexdef(indexrelid) FROM pg_index WHERE indrelid=c.oid
                )z),''),
                'types',COALESCE((SELECT json_agg(DISTINCT tn.nspname||'.'||t.typname) FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid JOIN pg_namespace tn ON tn.oid=t.typnamespace WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND tn.nspname IN ('public','private') AND t.typrelid=0),'[]'::json),
                'fk',COALESCE((SELECT json_agg(json_build_object('s',nn.nspname,'n',cc.relname)) FROM pg_constraint con JOIN pg_class cc ON cc.oid=con.confrelid JOIN pg_namespace nn ON nn.oid=cc.relnamespace WHERE con.conrelid=c.oid AND con.contype='f'),'[]'::json))
                FROM pg_class c WHERE c.oid={o}""")
                if data["kind"] not in ("r","p"):fail("foreign/view relation requires explicit review "+s+"."+n)
                if data["owner"] not in SAFE_ROLES:acl_issue(("table",s+"."+n,"owner",data["owner"],"",""))
                if data["types"]:fail("custom table types require exact schema review: "+",".join(data["types"]))
                pass # Unrelated trigger/FK/policy content is excluded, scan only selected DDL below.
                aclroles=sql(f"""SELECT COALESCE(json_agg(json_build_object('grantee',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'priv',a.privilege_type)),'[]'::json) FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner)))a WHERE c.oid={o}""")
                for a in aclroles:
                    if a["grantee"] not in SAFE_ROLES|{"PUBLIC"} or a["grantor"] not in SAFE_ROLES:acl_issue(("table",s+"."+n,"grant",a["grantee"],a["grantor"],a["priv"]))
                names=set() # Stop at relation shapes: do not traverse unrelated triggers, FK or policy dependencies.
                tables.append((s,n));metadata.append(["table",s+"."+n,data["owner"],""])
            deps=sql(f"""SELECT COALESCE(json_agg(DISTINCT jsonb_build_object('s',n.nspname,'n',p.proname)),'[]'::json) FROM pg_depend d JOIN pg_proc p ON d.refclassid='pg_proc'::regclass AND d.refobjid=p.oid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private','auth') AND ((d.classid='pg_proc'::regclass AND d.objid={o} AND {str(obj["k"]=="f").lower()}) OR (d.classid='pg_policy'::regclass AND d.objid IN (SELECT oid FROM pg_policy WHERE polrelid={o}) AND {str(obj["k"]=="r").lower()}) OR (d.classid='pg_trigger'::regclass AND d.objid IN (SELECT oid FROM pg_trigger WHERE tgrelid={o} AND NOT tgisinternal) AND {str(obj["k"]=="r").lower()}))""")
            if obj["k"]=="f": names.update((a["s"],a["n"],"f") for a in deps)
            for s1,n1,kind in sorted(names):
                if s1 not in SAFE_SCHEMA:fail("external schema dependency")
                matches=[x for x in index.get((s1,n1),[]) if x["k"]==kind]
                # Ambiguous overloaded functions must be explicitly resolved;
                # never recursively expand all overloads.
                if kind=="f" and len(matches)>1:
                    ambiguous.append((s+"."+n,s1+"."+n1,len(matches)))
                    if mode=="--inventory":print("AMBIGUOUS_METADATA "+json.dumps(ambiguous[-1]),flush=True)
                    continue
                pending += [{**x,"root":root,"via":s+"."+n} for x in matches]
        print("CLOSURE_COUNTS "+json.dumps(counts)+" TOTAL="+str(len(done)),flush=True)
        if mode=="--inventory":
            print("INVENTORY_ONLY_NO_ARCHIVE; unresolved overloads="+str(len(ambiguous)),flush=True)
            shutil.rmtree(work)
            return
        if ambiguous:fail("ambiguous dependency overloads; resolve inventory first")
        if acl_issues:
            fail("ACL metadata requires explicit review; no archive generated")
        if not tables:fail("empty dependency table set")
        # Export only reviewed table names; never dump source Auth tables. A
        # custom archive preserves table owner, grants, checks, triggers, RLS.
        cmd=["docker","exec","-e","PGOPTIONS=-c default_transaction_read_only=on",source,
             "pg_dump","-U","postgres","-d","postgres","--schema-only","--format=custom",
             "--no-comments","--no-security-labels"]
        for s,n in sorted(tables):cmd+=["--table="+qualified(s,n)]
        archive=run(cmd)
        toc=run(["docker","exec","-i",source,"pg_restore","--list"],archive).decode()
        if re.search(r"(?m)^\d+; \d+ \d+ (?:TABLE DATA|MATERIALIZED VIEW DATA|SEQUENCE SET|BLOB|BLOBS|LARGE OBJECT|FOREIGN|USER MAPPING|SERVER|EVENT TRIGGER|SUBSCRIPTION|PUBLICATION)\b",toc):
            fail("unsafe archive entry")
        for stage in ("pre-data","post-data"):
            ddl=run(["docker","exec","-i",source,"pg_restore","--section="+stage,"--file=-"],archive).decode()
            if stage=="post-data":
                # Keep integrity primitives, ACL and RLS state; unrelated
                # triggers, FKs and policies are out of fixture scope.
                # RLS without policies denies by default, not a bypass.
                parts=re.split(r"(?m)(?=^-- Name: .*; Type: .*; Schema: .*; Owner: .*$)",ddl)
                keep={"CONSTRAINT","CHECK CONSTRAINT","INDEX","INDEX ATTACH","ACL","DEFAULT ACL","ROW SECURITY"}
                omit={"FK CONSTRAINT","TRIGGER","POLICY","RULE"}
                out=[parts[0]]
                for part in parts[1:]:
                    m=re.match(r"^-- Name: .*; Type: (.*?); Schema: .*; Owner: .*$",part.splitlines()[0])
                    if not m:fail("unrecognized pg_restore entry")
                    kind=m.group(1)
                    if kind in keep:out.append(part)
                    elif kind not in omit:fail("unsupported post-data object type "+kind)
                ddl="".join(out)
                if re.search(r"(?im)^\s*CREATE\s+(?:POLICY|TRIGGER)|^\s*ALTER TABLE.*DISABLE ROW LEVEL SECURITY",ddl):fail("incorrect fixture filter")
            scan(ddl)
            (work/(stage+".sql")).write_text(ddl)
        (work/"functions.sql").write_text("SET check_function_bodies = false;\n"+"\n".join(f for _,f in sorted(funcs))+"\nRESET check_function_bodies;\n")
        (work/"metadata.json").write_text(json.dumps(sorted(metadata),indent=2))
        (work/"schema.toc").write_text(toc)
        # Native app-owned triggers on auth.users are deliberately excluded;
        # synthetic profile insertion supplies only the fixture profile.
        for path in work.iterdir():path.chmod(0o600)
        print("APPROVED_SCHEMA_SUBSET_LOCAL="+str(work))
        print("FUNCTIONS="+str(len(funcs))+" TABLES="+str(len(tables))+" DATA_ENTRIES=0")
        print("DIRECT_GATEWAY_FIXTURE_ONLY: real function bodies, no unrelated triggers/FKs/policies; not full-system acceptance. REVIEW_REQUIRED_BEFORE_TRANSFER")
    except BaseException:
        shutil.rmtree(work)
        raise
if __name__=="__main__":main()
