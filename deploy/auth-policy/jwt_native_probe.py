"""Native JWT acceptance with synthetic Auth users and fixture-only signing key.
Run ONLY from disposable internal Docker network via acceptance shell scripts.
No production credentials, endpoints, or tokens are accepted or printed.
"""
import base64, hashlib, hmac, http.server, json, os, threading, time
import urllib.request, urllib.error, urllib.parse
KEY=os.environ["TEST_JWT_SECRET"].encode()
ATTACKER_KEY=os.urandom(64)
FULL=os.environ.get("TEST_JWT_FULL")=="1"
GUARDED=os.environ.get("TEST_RT_GUARDED")=="1"
FAILURES=[]
def enc(value):return base64.urlsafe_b64encode(value).rstrip(b"=")
def obj(value):return enc(json.dumps(value,separators=(",",":")).encode())
def dec(value):return json.loads(base64.urlsafe_b64decode(value+"="*((4-len(value)%4)%4)))
def token(header,claims,key=KEY,digest=hashlib.sha256):
    raw=obj(header)+b"."+obj(claims)
    signature=b"" if header["alg"]=="none" else enc(hmac.new(key,raw,digest).digest())
    return (raw+b"."+signature).decode()
def req(host,path,token=None,data=None,method=None,raw=False):
    headers={"Content-Type":"text/plain" if isinstance(data,bytes) else "application/json"}
    if token:headers["Authorization"]="Bearer "+token
    if isinstance(data,dict):data=json.dumps(data).encode()
    request=urllib.request.Request("http://"+host+path,data,headers,method=method)
    try:
        with urllib.request.urlopen(request,timeout=10) as response:
            b=response.read()
            return response.status,b if raw else (json.loads(b) if b else {})
    except urllib.error.HTTPError as error:
        return error.code,{}
def auth(path,token=None,data=None,method=None):return req("api:9999",path,token,data,method)
def rest(path,token=None,data=None,method=None):return req("rest:3000",path,token,data,method)
def storage(path,token=None,data=None,method=None,raw=False):return req("storage:5000",path,token,data,method,raw)
def signup():
    data={"email":"jwt-verification-fixture@example.invalid","password":"unique-acceptance-fixture-password-026"}
    status,_=auth("/signup",data=data)
    assert status==200,("fixture signup",status)
    status,result=auth("/token?grant_type=password",data=data)
    assert status==200,("fixture login",status)
    return result["access_token"]

# Local sentinel only: no external DNS or HTTP destination. The container has
# no external network; any attempted jku/x5u lookup reaches this synthetic endpoint.
class KeySink(http.server.BaseHTTPRequestHandler):
    hits=0
    def do_GET(self):
        KeySink.hits+=1
        data=json.dumps({"keys":[{"kty":"oct","k":enc(ATTACKER_KEY).decode(),"kid":"fixture-attacker","alg":"HS256"}]}).encode()
        self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Content-Length",str(len(data)));self.end_headers();self.wfile.write(data)
    def log_message(self,*args):pass
server=http.server.ThreadingHTTPServer(("0.0.0.0",8765),KeySink)
threading.Thread(target=server.serve_forever,daemon=True).start()

for i in range(60):
    try:
        if auth("/health")[0]==200 and rest("/")[0] in (200,401):break
    except Exception:time.sleep(2)
else:raise SystemExit("JWT fixture services unavailable")
native=signup()
header=dec(native.split(".")[0]);claims=dec(native.split(".")[1])
assert header.get("alg")=="HS256","fixture issuer is not configured for HS256"
assert claims.get("session_id") and claims.get("sub") and claims.get("role")=="authenticated","native fixture lacks expected claims"
assert auth("/user",native)[0]==200,"Auth positive control failed"
assert rest("/session_probe?select=id",native)[0]==200,"PostgREST positive control failed"
resigned=token(header,claims)
assert auth("/user",resigned)[0]==200,"trusted synthetic re-sign Auth control failed"
assert rest("/session_probe?select=id",resigned)[0]==200,"trusted synthetic re-sign REST control failed"

checks={
    "none":token({**header,"alg":"none"},claims),
    "bad_signature":token(header,claims,ATTACKER_KEY),
    "tampered_claim":native.split(".")[0]+"."+obj({**claims,"role":"service_role"}).decode()+"."+native.split(".")[2],
    "wrong_hmac_384":token({**header,"alg":"HS384"},claims,KEY,hashlib.sha384),
    "wrong_hmac_512":token({**header,"alg":"HS512"},claims,KEY,hashlib.sha512),
    "attacker_jwk":token({**header,"jwk":{"kty":"oct","k":enc(ATTACKER_KEY).decode(),"alg":"HS256"}},claims,ATTACKER_KEY),
    "attacker_jku":token({**header,"kid":"fixture-attacker","jku":"http://jwt-key-sink:8765/jwks"},claims,ATTACKER_KEY),
    "attacker_x5u":token({**header,"kid":"fixture-attacker","x5u":"http://jwt-key-sink:8765/cert"},claims,ATTACKER_KEY),
    "expired":token(header,{**claims,"exp":int(time.time())-600}),
    "future_nbf":token(header,{**claims,"nbf":int(time.time())+600}),
}
# Even a genuine trusted-signature token must not cause external key resolution.
# Accepting it while ignoring unrelated headers is diagnostic, not proof of an
# untrusted source being accepted; actual lookup/rejection is reported separately.
trusted_extra={
    "trusted_sig_untrusted_jwk":token({**header,"jwk":{"kty":"oct","k":enc(ATTACKER_KEY).decode(),"alg":"HS256"}},claims),
    "trusted_sig_untrusted_jku":token({**header,"jku":"http://jwt-key-sink:8765/jwks"},claims),
    "trusted_sig_untrusted_x5u":token({**header,"x5u":"http://jwt-key-sink:8765/cert"},claims),
}

def verdict(layer,name,status):
    valid_denial=isinstance(status,int) and 400<=status<500
    print(layer+" "+name+" "+str(status)+" "+("PASS" if valid_denial else "FAIL"),flush=True)
    if not valid_denial:FAILURES.append(layer+":"+name)

for name,value in checks.items():
    verdict("AUTH",name,auth("/user",value)[0])
    verdict("REST",name,rest("/session_probe?select=id",value)[0])
for name,value in trusted_extra.items():
    print("AUTH_HEADER_DIAGNOSTIC",name,auth("/user",value)[0],flush=True)
    print("REST_HEADER_DIAGNOSTIC",name,rest("/session_probe?select=id",value)[0],flush=True)

# Raw Phoenix class copied from the tested native Realtime fixture; never refresh
# or replace a supplied synthetic test JWT. No tokens or payload data are printed.
class WS:
    def __init__(self, token,version=1):
        self.version=version
        self.socket=socket.create_connection((RT_HOST,RT_PORT),timeout=10)
        self.socket.settimeout(10)
        self.buf=b""
        self.ref=0
        self.closed=False
        self.close_code=None
        self.events=[]
        key=base64.b64encode(os.urandom(16)).decode()
        path=RT_PATH+"?apikey="+urllib.parse.quote(ANON,safe="")+"&vsn="+("2.0.0" if self.version==2 else "1.0.0")
        self.socket.sendall((f"GET {path} HTTP/1.1\r\nHost: {RT_HOST}:{RT_PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        while b"\r\n\r\n" not in self.buf:
            data=self.socket.recv(4096)
            assert data,"websocket handshake closed"
            self.buf+=data
        response,self.buf=self.buf.split(b"\r\n\r\n",1)
        assert response.startswith(b"HTTP/1.1 101"),"Realtime upgrade failed"
        accept=base64.b64encode(hashlib.sha1((key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
        assert accept.lower() in response.lower(),"invalid WebSocket handshake accept"
        self.token=token
        self.join_ref=None
        self.last_heartbeat=time.monotonic()

    def send_frame(self,opcode,payload):
        if self.closed: return
        n=len(payload); mask=os.urandom(4)
        head=bytes([0x80|opcode])
        if n<126: head+=bytes([0x80|n])
        elif n<65536: head+=bytes([0x80|126])+struct.pack("!H",n)
        else: head+=bytes([0x80|127])+struct.pack("!Q",n)
        self.socket.sendall(head+mask+bytes(b^mask[i%4] for i,b in enumerate(payload)))

    def send(self,event,payload,topic=TOPIC):
        self.ref+=1
        ref=str(self.ref)
        if event=="phx_join": self.join_ref=ref
        value=[self.join_ref,ref,topic,event,payload] if self.version==2 else {"topic":topic,"event":event,"payload":payload,"ref":ref,"join_ref":self.join_ref}
        self.send_frame(1,json.dumps(value).encode())
        return ref

    def take(self,n,deadline):
        while len(self.buf)<n:
            t=deadline-time.monotonic()
            if t<=0 or not select.select([self.socket],[],[],t)[0]: raise TimeoutError
            chunk=self.socket.recv(65536)
            if not chunk: self.closed=True;raise EOFError
            self.buf+=chunk
        result,self.buf=self.buf[:n],self.buf[n:]
        return result

    def receive(self,deadline):
        # Wait for the first bytes, then read a full frame with bounded I/O.
        h=self.take(2,deadline)
        op=h[0]&15;n=h[1]&127
        if n==126:n=struct.unpack("!H",self.take(2,deadline))[0]
        elif n==127:n=struct.unpack("!Q",self.take(8,deadline))[0]
        assert n<2**20,"unexpected fixture frame size"
        assert not h[1]&128,"unexpected masked server frame"
        data=self.take(n,deadline)
        if op==8:
            self.closed=True
            self.close_code=struct.unpack('!H',data[:2])[0] if len(data)>=2 else None
            raise EOFError
        if op==9:self.send_frame(10,data);return None
        if op==10:return None
        assert h[0]&128,"unexpected fragmented Phoenix frame"
        if op==2:
            assert self.version==2 and len(data)>=5 and data[0]==4,"unexpected binary server frame"
            t,e,m,encoding=data[1:5];offset=5+t+e+m
            assert offset<=len(data) and encoding==1,"unexpected binary broadcast encoding"
            return {"topic":data[5:5+t].decode(),"event":"broadcast","payload":{"event":data[5+t:5+t+e].decode(),"payload":json.loads(data[offset:])}}
        assert op==1
        value=json.loads(data)
        if isinstance(value,list):
            j,r,t,e,p=value
            return {"topic":t,"event":e,"payload":p,"ref":r,"join_ref":j}
        return value

    def wait(self,predicate,seconds=15):
        deadline=time.monotonic()+seconds
        if not self.closed and time.monotonic()-self.last_heartbeat>8:
            self.send("heartbeat",{},"phoenix")
            self.last_heartbeat=time.monotonic()
        try:
            while time.monotonic()<deadline:
                m=self.receive(deadline)
                if m is not None:
                    self.events.append(str(m.get('event','unknown')))
                    if predicate(m): return m
        except (TimeoutError,EOFError,ConnectionError): pass
        return None

    def join(self,timeout=12):
        ref=self.send("phx_join",{"config":{"private":True,"broadcast":{"ack":True,"self":False},"presence":{"enabled":False,"key":""},"postgres_changes":[{"event":"INSERT","schema":"public","table":"session_probe"}]},"access_token":self.token})
        return self.wait(lambda m:m.get("event")=="phx_reply" and m.get("ref")==ref,timeout)

    def publish(self,marker):
        if self.version==1:
            self.send("broadcast",{"type":"broadcast","event":"test","payload":{"marker":marker}})
        else:
            self.ref+=1
            j=self.join_ref.encode();r=str(self.ref).encode();t=TOPIC.encode();e=b"test"
            self.send_frame(2,bytes([3,len(j),len(r),len(t),len(e),0,1])+j+r+t+e+json.dumps({"marker":marker}).encode())

    def receives(self,marker,seconds=8):
        return bool(self.wait(lambda m:m.get("event")=="broadcast" and m.get("payload",{}).get("payload",{}).get("marker")==marker,seconds))

    def sees_row(self,number,seconds=8):
        def match(m):
            if m.get("event")!="postgres_changes":return False
            data=m.get("payload",{}).get("data",{})
            return data.get("record",{}).get("id")==number
        return bool(self.wait(match,seconds))

    def close(self):
        try:self.socket.close()
        except OSError:pass

def rt_join(value):
    client=WS(value)
    try:
        reply=client.join()
        if reply:
            return "allowed" if reply.get("payload",{}).get("status")=="ok" else "denied"
        return "closed" if client.closed else "timeout"
    finally:client.close()

if FULL:
    service=os.environ["TEST_SERVICE"]
    bucket="asvs-jwt-probe"
    assert storage("/bucket",service,{"id":bucket,"name":bucket,"public":False})[0] in (200,201),"Storage bucket fixture failed"
    assert storage("/object/"+bucket+"/fixture.txt",service,b"harmless synthetic bytes","POST")[0] in (200,201),"Storage upload fixture failed"
    object_path="/object/authenticated/"+bucket+"/fixture.txt"
    assert storage(object_path,native,raw=True)==(200,b"harmless synthetic bytes"),"Storage positive control failed"
    for name,value in checks.items():verdict("STORAGE",name,storage(object_path,value,raw=True)[0])
    for name,value in trusted_extra.items():print("STORAGE_HEADER_DIAGNOSTIC",name,storage(object_path,value,raw=True)[0],flush=True)
    assert storage(object_path,native,raw=True)==(200,b"harmless synthetic bytes"),"Storage final positive control failed"
    # Real external guard and native Phoenix path. Raw protocol avoids SDK replacing
    # the test JWT. Import only the stand-alone WS class definitions, not the probe.
    import socket,select,struct
    ANON=os.environ["TEST_ANON"]
    TOPIC="realtime:asvs-jwt-fixture"
    RT_HOST="guard" if GUARDED else "realtime-dev.supabase-realtime"
    RT_PORT=8098 if GUARDED else 4000
    RT_PATH="/realtime/v1/websocket" if GUARDED else "/socket/websocket"
    assert rt_join(native)=="allowed","Realtime initial positive control failed"
    for name,value in checks.items():
        outcome=rt_join(value)
        print("REALTIME",name,outcome,flush=True)
        if outcome not in ("denied","closed"):FAILURES.append("REALTIME:"+name)
    assert rt_join(native)=="allowed","Realtime positive control failed"

assert auth("/user",native)[0]==200 and rest("/session_probe?select=id",native)[0]==200,"final native positive controls failed"
# Allow any deferred header-source attempts to complete within the test interval.
time.sleep(1)
print("UNTRUSTED_KEY_SOURCE_HTTP_HITS",KeySink.hits,flush=True)
if KeySink.hits:FAILURES.append("untrusted_source_lookup")
server.shutdown()
if FAILURES:raise SystemExit("NATIVE_JWT_FAIL: "+",".join(FAILURES))
print("NATIVE_JWT_ACCEPTANCE_PASS",flush=True)
