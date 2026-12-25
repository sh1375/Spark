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

victim=signup("stale-realtime@example.invalid")
peer=signup("healthy-realtime@example.invalid")
tok=victim["access_token"];good=peer["access_token"]
assert rest("/session_probe?select=id",token=tok)[0]==200
s,_=storage("/bucket",SERVICE,{"id":"asvs-private-probe","name":"asvs-private-probe","public":False})
assert s in (200,201),("storage bucket create",s)
s,_=storage("/object/asvs-private-probe/probe.txt",SERVICE,b"synthetic harmless bytes","POST")
assert s in (200,201),("storage upload",s)
p="/object/authenticated/asvs-private-probe/probe.txt"
assert storage(p,tok,raw=True)==(200,b"synthetic harmless bytes"),"healthy storage read failed"

if GUARDED:
    # Positive direct native join isolates Phoenix/tenant issues from the gateway.
    status,state=rest('/rpc/spark_realtime_authorize_v1',{},tok,'POST')
    assert status==200 and state.get('has_session') is True and state.get('access_level')=='FULL',('guard RPC positive control',status)
    print('FIXTURE_RPC_AUTH_POSITIVE_PASS',flush=True)
    saved_host,saved_port,saved_path=RT_HOST,RT_PORT,RT_PATH
    RT_HOST,RT_PORT,RT_PATH='realtime-dev.supabase-realtime',4000,'/socket/websocket'
    direct=WS(tok)
    try:
        direct_reply=direct.join()
        assert direct_reply and direct_reply['payload']['status']=='ok',('direct private join',direct_reply and direct_reply['payload'].get('status'),direct.close_code,direct.events)
        print('FIXTURE_DIRECT_PRIVATE_JOIN_PASS',flush=True)
    finally:
        direct.close()
        RT_HOST,RT_PORT,RT_PATH=saved_host,saved_port,saved_path

a=WS(tok);b=None
try:
    reply=a.join()
    assert reply and reply['payload']['status']=='ok',('private join victim',reply and reply['payload'].get('status'),a.close_code,a.events)
    b=WS(good)
    reply=b.join()
    assert reply and reply['payload']['status']=='ok',('private join peer',reply and reply['payload'].get('status'),b.close_code,b.events)
    b.publish("before")
    assert a.receives("before",15),"before-revoke broadcast transport failed"
    # Confirm actual per-event row delivery before we infer denial.
    for n in range(10,15):
        assert rest("/session_probe",{"id":n},SERVICE,"POST")[0] in (200,201,204)
        if a.sees_row(n,4):break
    else: raise SystemExit("Before-revoke Postgres Changes delivery failed")
    status,data=rest("/rpc/revoke_all_sessions",{"p_user_id":victim["user"]["id"]},SERVICE)
    assert status==200 and data.get("ok"),"native revoke failed"
    assert rest("/session_probe?select=id",token=tok)[0] in (401,403),"stale REST JWT accepted"
    assert rest("/session_probe?select=id",token=good)[0]==200,"unrelated REST session affected"
    stale_storage=storage(p,tok,raw=True)[0]
    assert 400<=stale_storage<500,("stale Storage JWT accepted",stale_storage)
    assert storage(p,good,raw=True)==(200,b"synthetic harmless bytes"),"unrelated Storage session affected"
    refresh_status,_=auth("/token?grant_type=refresh_token",{"refresh_token":victim["refresh_token"]})
    assert 400<=refresh_status<500,"stale refresh token accepted"
    print("NATIVE_REST_STORAGE_REVOKE_PASS",flush=True)
    # A hostile client sends no new JWT and keeps its existing established socket.
    b.publish("after")
    leaked=a.receives("after",8)
    print("ESTABLISHED_BROADCAST_READ_"+("FAIL" if leaked else "PASS"),flush=True)
    try:a.publish("from-revoked")
    except (OSError,ConnectionError):pass
    published=b.receives("from-revoked",8)
    print("ESTABLISHED_BROADCAST_WRITE_"+("FAIL" if published else "PASS"),flush=True)
    assert rest("/session_probe",{"id":99},SERVICE,"POST")[0] in (200,201,204)
    # Healthy subscribed peer must receive same event: otherwise not a valid test.
    assert b.sees_row(99,15),"healthy peer no post-revocation Postgres Changes event"
    postgres_leak=a.sees_row(99,8)
    print("ESTABLISHED_POSTGRES_CHANGES_"+("FAIL" if postgres_leak else "PASS"),flush=True)
    newcomer=WS(tok)
    try:
        reply=newcomer.join()
        reconnect_allowed=bool(reply and reply.get("payload",{}).get("status")=="ok")
        print("PRIVATE_RECONNECT_"+("FAIL" if reconnect_allowed else "PASS"),flush=True)
    finally:newcomer.close()
finally:
    a.close()
    if b: b.close()
# Repeat the cached-broadcast acceptance with the app SDK's actual Phoenix v2
# tuple and binary user-broadcast wire format, and a fresh independent session.
v2_victim=signup("stale-v2-realtime@example.invalid")
v2_peer=signup("healthy-v2-realtime@example.invalid")
v=WS(v2_victim["access_token"],2);w=None
try:
    reply=v.join()
    assert reply and reply["payload"]["status"]=="ok",("Phoenix v2 victim join failed",v.close_code,v.events)
    w=WS(v2_peer["access_token"],2)
    reply=w.join()
    assert reply and reply["payload"]["status"]=="ok",("Phoenix v2 peer join failed",w.close_code,w.events)
    w.publish("before-v2")
    assert v.receives("before-v2",15),"before-revoke SDK binary broadcast failed"
    status,data=rest("/rpc/revoke_all_sessions",{"p_user_id":v2_victim["user"]["id"]},SERVICE)
    assert status==200 and data.get("ok"),"v2 native revoke failed"
    w.publish("after-v2")
    v2_read=v.receives("after-v2",8)
    try:v.publish("stale-v2")
    except (OSError,ConnectionError):pass
    v2_write=w.receives("stale-v2",8)
    print("ESTABLISHED_BINARY_BROADCAST_READ_"+("FAIL" if v2_read else "PASS"),flush=True)
    print("ESTABLISHED_BINARY_BROADCAST_WRITE_"+("FAIL" if v2_write else "PASS"),flush=True)
    if any((leaked,published,postgres_leak,reconnect_allowed,v2_read,v2_write)):
        raise SystemExit("SESSION_REALTIME_FAIL: existing socket authorization remains active")
    print("NATIVE_REST_STORAGE_REALTIME_PASS")
finally:
    v.close()
    if w: w.close()
