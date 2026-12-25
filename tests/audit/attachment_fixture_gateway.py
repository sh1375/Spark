"""Internal disposable reverse proxy: actual HTTP forwarding, not mock Auth/Storage.
Never run externally or use as a production gateway.
"""
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROUTES = {
    "/auth/v1/": ("auth", 9999),
    "/rest/v1/": ("rest", 3000),
    "/storage/v1/": ("storage", 5000),
    "/functions/v1/": ("edge", 9000),
}
MAX = 52 * 1024 * 1024
HOP = {"connection", "transfer-encoding", "keep-alive", "proxy-authenticate",
       "proxy-authorization", "te", "trailers", "upgrade", "host", "content-length", "expect"}

class Proxy(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, fmt, *args):
        pass
    def read_body(self):
        chunks = []
        size = 0
        if self.headers.get("Transfer-Encoding","").lower() == "chunked":
            while True:
                line = self.rfile.readline(128)
                if not line.endswith(b"\r\n"):
                    raise ValueError("chunk")
                n = int(line.split(b";",1)[0].strip(),16)
                if n == 0:
                    while True:
                        trailer = self.rfile.readline(4096)
                        if trailer in (b"\r\n",b""):
                            break
                    break
                size += n
                if size > MAX:
                    raise OverflowError()
                data = self.rfile.read(n)
                if len(data) != n or self.rfile.read(2) != b"\r\n":
                    raise ValueError("chunk")
                chunks.append(data)
            return b"".join(chunks)
        n = int(self.headers.get("Content-Length","0"))
        if not 0 <= n <= MAX:
            raise OverflowError()
        data = self.rfile.read(n) if n else b""
        if len(data) != n:
            raise ValueError("incomplete")
        return data
    def forward(self):
        self.close_connection = True
        target = next(((prefix, endpoint) for prefix, endpoint in ROUTES.items() if self.path.startswith(prefix)), None)
        if target is None:
            self.send_error(404)
            return
        prefix,(host,port)=target
        path = "/" + self.path[len(prefix):]
        if path.startswith("//") or "\r" in path or "\n" in path:
            self.send_error(400)
            return
        conn = None
        try:
            body = self.read_body()
            headers = {k:v for k,v in self.headers.items() if k.lower() not in HOP}
            headers["Host"] = f"{host}:{port}"
            headers["Content-Length"] = str(len(body))
            headers["Connection"] = "close"
            conn=http.client.HTTPConnection(host,port,timeout=60)
            conn.request(self.command,path,body,headers)
            res=conn.getresponse()
            data=res.read(MAX+1)
            if len(data)>MAX:
                raise OverflowError()
            self.send_response_only(res.status)
            for k,v in res.getheaders():
                if k.lower() not in HOP:
                    self.send_header(k,v)
            self.send_header("Content-Length",str(len(data)))
            self.send_header("Connection","close")
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)
        except OverflowError:
            self.send_error(413)
        except Exception:
            self.send_error(502)
        finally:
            if conn is not None:
                conn.close()
    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = do_HEAD = forward

if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0",8000),Proxy).serve_forever()
