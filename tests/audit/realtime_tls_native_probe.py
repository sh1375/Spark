"""Synthetic native Realtime private channel over CA-verified gateway WSS."""
import base64,hashlib,hmac,json,os,select,socket,ssl,struct,time,urllib.parse,urllib.request
from urllib.error import HTTPError,URLError

SECRET=os.environ["TEST_JWT"]
CTX=ssl.create_default_context(cafile="/ca.crt")
TOPIC="realtime:spark-tls-private-fixture"

def token(role,sub=None):
    def enc(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
    claims={"role":role,"aud":"authenticated","exp":int(time.time())+900}
    if sub:claims["sub"]=sub
    data=enc(b'{"alg":"HS256","typ":"JWT"}')+b"."+enc(json.dumps(claims).encode())
    return (data+b"."+enc(hmac.new(SECRET.encode(),data,hashlib.sha256).digest())).decode()

ANON=token("anon")
SERVICE=token("service_role")
for _ in range(90):
    try:
        req=urllib.request.Request("https://gateway:8445/api/tenants/realtime-dev/health",headers={"Authorization":"Bearer "+SERVICE})
        with urllib.request.urlopen(req,context=CTX,timeout=3) as response:
            if response.status==200 and json.load(response).get("data",{}).get("healthy") is True:break
    except Exception:pass
    time.sleep(2)
else:raise SystemExit("Native Realtime HTTPS health after restart failed")
# Raw application endpoint must remain inaccessible after real native startup.
for host in (os.environ["TEST_IPV4"],"["+os.environ["TEST_IPV6"]+"]"):
    try:urllib.request.urlopen("http://"+host+":4000/",timeout=3)
    except HTTPError:raise SystemExit("Native raw Realtime path reached HTTP server")
    except (OSError,URLError):pass
    else:raise SystemExit("Native raw Realtime bypass")

class WS:
    def __init__(self, access):
        self.socket=CTX.wrap_socket(socket.create_connection(("gateway",8445),timeout=10),server_hostname="gateway")
        self.buf=b"";self.ref=0;self.join_ref=None;self.access=access
        key=base64.b64encode(os.urandom(16)).decode()
        path="/socket/websocket?apikey="+urllib.parse.quote(ANON,safe="")+"&vsn=1.0.0"
        self.socket.sendall((f"GET {path} HTTP/1.1\r\nHost: gateway:8445\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        while b"\r\n\r\n" not in self.buf:
            data=self.socket.recv(4096)
            assert data,"websocket handshake closed"
            self.buf+=data
        response,self.buf=self.buf.split(b"\r\n\r\n",1)
        assert response.startswith(b"HTTP/1.1 101"),"Native Realtime WSS upgrade failed"
        accept=base64.b64encode(hashlib.sha1((key+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
        assert accept.lower() in response.lower(),"invalid WebSocket handshake accept"

    def send_frame(self,opcode,payload):
        n=len(payload);mask=os.urandom(4);head=bytes([0x80|opcode])
        if n<126:head+=bytes([0x80|n])
        elif n<65536:head+=bytes([0x80|126])+struct.pack("!H",n)
        else:raise ValueError("unexpected fixture size")
        self.socket.sendall(head+mask+bytes(b^mask[i%4] for i,b in enumerate(payload)))

    def send(self,event,payload):
        self.ref+=1;ref=str(self.ref)
        if event=="phx_join":self.join_ref=ref
        value={"topic":TOPIC,"event":event,"payload":payload,"ref":ref,"join_ref":self.join_ref}
        self.send_frame(1,json.dumps(value).encode())
        return ref

    def take(self,n,deadline):
        while len(self.buf)<n:
            t=deadline-time.monotonic()
            if t<=0:raise TimeoutError
            # TLS may have buffered application bytes even when select reports no raw socket data.
            if not self.socket.pending() and not select.select([self.socket],[],[],t)[0]:raise TimeoutError
            chunk=self.socket.recv(65536)
            if not chunk:raise EOFError
            self.buf+=chunk
        result,self.buf=self.buf[:n],self.buf[n:]
        return result

    def receive(self,deadline):
        h=self.take(2,deadline);op=h[0]&15;n=h[1]&127
        if n==126:n=struct.unpack("!H",self.take(2,deadline))[0]
        elif n==127:n=struct.unpack("!Q",self.take(8,deadline))[0]
        assert n<2**20 and not h[1]&128
        data=self.take(n,deadline)
        if op==8:raise EOFError
        if op==9:self.send_frame(10,data);return None
        if op==10:return None
        assert h[0]&128 and op==1
        return json.loads(data)

    def wait(self,predicate,seconds=20):
        deadline=time.monotonic()+seconds
        while time.monotonic()<deadline:
            message=self.receive(deadline)
            if message and predicate(message):return message
        raise TimeoutError

    def join(self):
        ref=self.send("phx_join",{"config":{"private":True,"broadcast":{"ack":True,"self":False},
            "presence":{"enabled":False,"key":""},"postgres_changes":[]},"access_token":self.access})
        return self.wait(lambda m:m.get("event")=="phx_reply" and m.get("ref")==ref)

    def broadcast(self,marker):
        ref=self.send("broadcast",{"type":"broadcast","event":"test","payload":{"marker":marker}})
        reply=self.wait(lambda m:m.get("event")=="phx_reply" and m.get("ref")==ref)
        assert reply["payload"]["status"]=="ok"

    def receives(self,marker):
        return self.wait(lambda m:m.get("event")=="broadcast" and m.get("payload",{}).get("payload",{}).get("marker")==marker)

    def close(self):self.socket.close()

a=WS(token("authenticated","11111111-1111-4111-8111-111111111111"))
b=WS(token("authenticated","22222222-2222-4222-8222-222222222222"))
try:
    assert a.join()["payload"]["status"]=="ok","authorized private join A denied"
    assert b.join()["payload"]["status"]=="ok","authorized private join B denied"
    b.broadcast("positive-native-wss")
    assert a.receives("positive-native-wss"),"native WSS broadcast not delivered"
    for access in (token("authenticated","33333333-3333-4333-8333-333333333333"),ANON,"invalid-token"):
        bad=WS(access)
        try:
            try:reply=bad.join()
            except EOFError:pass # explicit close is a denied connection
            else:assert reply["payload"]["status"]!="ok","Unauthorized native private join succeeded"
        finally:bad.close()
    b.broadcast("after-denials")
    assert a.receives("after-denials"),"authorized network lost after negative cases"
    print("REALTIME_NATIVE_WSS_PRIVATE_BROADCAST_AUTHZ_PASS")
finally:
    a.close();b.close()
