#!/usr/bin/env python3
"""Offline Spark internal TLS issuance. CA private key stays on the approved
signing host; service private keys are created only where their CSR is made.
No networking, no production deployment, no TLS validation bypass.
"""
import argparse, ipaddress, os, pathlib, re, secrets, stat, subprocess, tempfile

def run(*args):
    subprocess.run(["openssl", *map(str,args)], check=True, stdout=subprocess.DEVNULL if args[0]=="genpkey" else None)

def directory(path):
    path=pathlib.Path(path).absolute()
    path.mkdir(mode=0o700,parents=False,exist_ok=False)
    return path

def checked(path, private=False):
    p=pathlib.Path(path).absolute()
    info=p.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid():
        raise ValueError("invalid PKI file")
    if private and stat.S_IMODE(info.st_mode)!=0o600:
        raise ValueError("private key permissions invalid")
    return p

def sans(dns,ips):
    result=[]
    for name in dns:
        if len(name)>253 or not all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?",label) for label in name.split(".")):
            raise ValueError("invalid DNS SAN")
        result.append("DNS:"+name.lower())
    for address in ips: result.append("IP:"+str(ipaddress.ip_address(address)))
    if not result or len(result)!=len(set(result)): raise ValueError("unique SAN required")
    return ",".join(result)

def key(path):
    run("genpkey","-algorithm","EC","-pkeyopt","ec_paramgen_curve:prime256v1","-out",path)
    os.chmod(path,0o600)

def init_ca(out):
    dst=directory(out)
    key(dst/"ca.key")
    run("req","-new","-x509","-sha256","-days","3650","-key",dst/"ca.key","-out",dst/"ca.crt",
        "-subj","/CN=Spark internal service CA",
        "-addext","basicConstraints=critical,CA:TRUE,pathlen:0",
        "-addext","keyUsage=critical,keyCertSign,cRLSign",
        "-addext","subjectKeyIdentifier=hash")
    print("CA_READY; retain ca.key only on the approved offline signing host")

def csr(out,name,dns,ips):
    if not re.fullmatch(r"[a-zA-Z0-9-]{1,63}",name): raise ValueError("invalid service name")
    identities=sans(dns,ips)
    dst=directory(out)
    key(dst/"service.key")
    run("req","-new","-sha256","-key",dst/"service.key","-out",dst/"service.csr","-subj","/CN="+name,"-addext","subjectAltName="+identities)
    print("CSR_READY; transfer the CSR only")

def issue(ca_dir,request,out,dns,ips,purpose,days):
    if not 1<=days<=90: raise ValueError("leaf validity must be 1..90 days")
    identities=sans(dns,ips)
    ca=pathlib.Path(ca_dir)
    ca_key=checked(ca/"ca.key",True); ca_cert=checked(ca/"ca.crt")
    request=checked(request)
    run("req","-in",request,"-verify","-noout")
    dst=directory(out)
    usage={"server":"serverAuth","client":"clientAuth"}[purpose]
    # The signer explicitly supplies approved SANs. Ignore requested extensions.
    with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=dst) as cfg:
        cfg.write("[leaf]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage="+usage+"\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\nsubjectAltName="+identities+"\n")
        cfg.flush()
        run("x509","-req","-in",request,"-CA",ca_cert,"-CAkey",ca_key,"-set_serial","0x"+secrets.token_hex(16),
            "-days",str(days),"-sha256","-extfile",cfg.name,"-extensions","leaf","-out",dst/"service.crt")
    run("verify","-x509_strict","-purpose","sslserver" if purpose=="server" else "sslclient","-CAfile",ca_cert,dst/"service.crt")
    print("CERT_READY; transfer service.crt and ca.crt, never ca.key")
    
def main():
    parser=argparse.ArgumentParser(description=__doc__)
    commands=parser.add_subparsers(dest="command",required=True)
    init=commands.add_parser("init-ca"); init.add_argument("out")
    req=commands.add_parser("csr"); req.add_argument("out"); req.add_argument("--name",required=True)
    sign=commands.add_parser("issue"); sign.add_argument("ca_dir"); sign.add_argument("request"); sign.add_argument("out")
    sign.add_argument("--purpose",choices=["server","client"],required=True); sign.add_argument("--days",type=int,default=90)
    for child in (req,sign):
        child.add_argument("--dns",action="append",default=[]); child.add_argument("--ip",action="append",default=[])
    args=parser.parse_args()
    os.umask(0o077)
    if args.command=="init-ca": init_ca(args.out)
    elif args.command=="csr": csr(args.out,args.name,args.dns,args.ip)
    else: issue(args.ca_dir,args.request,args.out,args.dns,args.ip,args.purpose,args.days)

if __name__=="__main__": main()
