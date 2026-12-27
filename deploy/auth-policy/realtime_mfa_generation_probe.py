"""Real native Auth, PostgREST, Storage API and Realtime wire-protocol acceptance.
Only run inside disposable isolated Docker network from test_realtime_runtime.sh.
No SDK (which might refresh a JWT or remove stale channels) is used.
"""
import base64, hashlib, json, os, select, socket, struct, time
import urllib.request, urllib.error, urllib.parse

ANON=os.environ["TEST_ANON"]
SERVICE=os.environ["TEST_SERVICE"]
GUARDED=os.environ.get("TEST_RT_GUARDED","0")=="1"
RT_HOST="guard" if GUARDED else "realtime-dev.supabase-realtime"
RT_PORT=8098 if GUARDED else 4000
RT_PATH="/realtime/v1/websocket" if GUARDED else "/socket/websocket"
TOPIC="realtime:asvs-revocation-fixture"

def request(host,path,token=None,data=None,method=None,raw=False):
    headers={"Content-Type":"text/plain" if isinstance(data,bytes) else "application/json"}
    if token: headers["Authorization"]="Bearer "+token
    if isinstance(data,dict): data=json.dumps(data).encode()
    req=urllib.request.Request("http://"+host+path,data,headers,method=method)
    try:
        with urllib.request.urlopen(req,timeout=10) as r:
            b=r.read()
            return r.status,b if raw else (json.loads(b) if b else {})
    except urllib.error.HTTPError as e:
        try: return e.code,json.load(e)
        except Exception: return e.code,{}

def auth(path,data=None,token=None,method=None):
    return request("api:9999",path,token,data,method)
def rest(path,data=None,token=None,method=None):
    return request("rest:3000",path,token,data,method)
def storage(path,token,data=None,method=None,raw=False):
    return request("storage:5000",path,token,data,method,raw)

def signup(email):
    status,_=auth("/signup",{"email":email,"password":"isolated-realtime-fixture-253"})
    assert status==200,("signup",status)
    status,body=auth("/token?grant_type=password",{"email":email,"password":"isolated-realtime-fixture-253"})
    assert status==200,("login",status)
    return body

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

    def join(self):
        ref=self.send("phx_join",{"config":{"private":True,"broadcast":{"ack":True,"self":False},"presence":{"enabled":False,"key":""},"postgres_changes":[{"event":"INSERT","schema":"public","table":"session_probe"}]},"access_token":self.token})
        return self.wait(lambda m:m.get("event")=="phx_reply" and m.get("ref")==ref,20)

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

for _ in range(60):
    try:
        if auth("/health")[0]==200 and rest("/",token=SERVICE)[0]==200 and storage("/status",SERVICE,raw=True)[0]==200:
            if GUARDED and request("guard:8098","/does-not-exist",raw=True)[0]!=404:continue
            break
    except Exception:time.sleep(2)
else: raise SystemExit("Service availability test failed")


import hmac
assert GUARDED,"generation proof requires actual Realtime gateway guard"
victim=signup("mfa-realtime-fixture@example.invalid")
peer=signup("mfa-realtime-peer@example.invalid")
old=victim["access_token"];good=peer["access_token"]
assert rest("/session_probe?select=id",token=old)[0]==200
status,_=storage("/bucket",SERVICE,{"id":"asvs-private-probe","name":"asvs-private-probe","public":False})
assert status in (200,201)
status,_=storage("/object/asvs-private-probe/probe.txt",SERVICE,b"synthetic harmless bytes","POST")
assert status in (200,201)
p="/object/authenticated/asvs-private-probe/probe.txt"
assert storage(p,old,raw=True)==(200,b"synthetic harmless bytes")
def claims(t):
    x=t.split(".")[1];return json.loads(base64.urlsafe_b64decode(x+"="*((4-len(x)%4)%4)))
a=WS(old,2);b=None;c=None
try:
    reply=a.join();assert reply and reply["payload"]["status"]=="ok","pre-MFA socket must be genuinely active"
    b=WS(good,2);reply=b.join();assert reply and reply["payload"]["status"]=="ok"
    b.publish("before-mfa");assert a.receives("before-mfa",15),"pre-MFA binary broadcast positive control failed"
    status,factor=auth("/factors",{"factor_type":"totp","friendly_name":"isolated-realtime-mfa"},old)
    assert status==200,("enroll",status)
    fid=factor["id"];secret=factor["totp"]["secret"]
    status,challenge=auth("/factors/"+fid+"/challenge",{},old);assert status==200
    if time.time()%30>25:time.sleep(6)
    key=base64.b32decode(secret.upper()+"="*((8-len(secret)%8)%8))
    digest=hmac.new(key,struct.pack(">Q",int(time.time())//30),hashlib.sha1).digest()
    off=digest[-1]&15;code=str((struct.unpack(">I",digest[off:off+4])[0]&0x7fffffff)%1000000).zfill(6)
    status,mfa=auth("/factors/"+fid+"/verify",{"challenge_id":challenge["id"],"code":code},old)
    assert status==200,("TOTP verify",status)
    new=mfa["access_token"]
    assert claims(new).get("spark_auth_generation")==1 and claims(new).get("aal")=="aal2" and claims(new)["session_id"]==claims(old)["session_id"]
    assert rest("/session_probe?select=id",token=old)[0] in (401,403),"old-generation REST accepted"
    assert rest("/session_probe?select=id",token=new)[0]==200,"new-generation REST rejected"
    stale_storage=storage(p,old,raw=True)[0]
    assert 400<=stale_storage<500,("old-generation Storage accepted",stale_storage)
    assert storage(p,new,raw=True)==(200,b"synthetic harmless bytes"),"new-generation Storage rejected"
    assert 400<=auth("/token?grant_type=refresh_token",{"refresh_token":victim["refresh_token"]})[0]<500
    print("MFA_GENERATION_REST_STORAGE_AND_REFRESH_PASS",flush=True)
    b.publish("after-mfa");assert not a.receives("after-mfa",8),"old-generation socket received binary broadcast"
    try:a.publish("old-mfa")
    except (OSError,ConnectionError):pass
    assert not b.receives("old-mfa",8),"old-generation socket published binary broadcast"
    c=WS(new,2);reply=c.join();assert reply and reply["payload"]["status"]=="ok","new-generation socket rejected"
    b.publish("new-mfa");assert c.receives("new-mfa",15),"new-generation socket did not receive"
    assert rest("/session_probe",{"id":999},SERVICE,"POST")[0] in (200,201,204)
    assert c.sees_row(999,15),"new-generation row-change positive control failed"
    assert not a.sees_row(999,8),"old-generation socket received row change"
    print("MFA_GENERATION_ESTABLISHED_REALTIME_PASS",flush=True)
finally:
    a.close()
    if b:b.close()
    if c:c.close()
print("Actual Auth, PostgREST, Storage, Realtime generation boundary PASS; modeled fixture business authorization, not complete production ASVS certification.")
