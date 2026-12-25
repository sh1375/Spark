import base64
import http.client
import re
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "lib" / "studio-session.sh"
TOKEN = "a" * 32

def auth_directives():
    source = SOURCE.read_text(encoding="utf-8")
    config = re.search(r"new=f'''(.*?)'''", source, re.S).group(1).replace("\\n", "\n")
    directives = [line.strip() for line in config.splitlines() if line.strip().startswith("auth_basic")]
    assert len(directives) == 2, directives
    assert "Set-Cookie" not in config
    assert "$spark_studio_auth_realm" not in config
    return directives

class StudioCookieBoundary(unittest.TestCase):
    def test_source_has_basic_only_without_bearer_cookie(self):
        directives = auth_directives()
        self.assertIn('auth_basic "Spark Studio";', directives)
        self.assertIn("auth_basic_user_file /etc/nginx/.spark-studio.htpasswd;", directives)
        source = SOURCE.read_text(encoding="utf-8")
        self.assertIn("s=s.replace(old,new)", source)
        self.assertIn('rm -f "$STUDIO_SESSION_TOKEN_FILE" "$STUDIO_SESSION_POLICY_FILE"', source)
        self.assertIn('htpasswd -n -i -B', source)

    @unittest.skipUnless(shutil.which("nginx") and shutil.which("openssl"), "requires local nginx and openssl")
    def test_actual_nginx_auth_cookie_boundary(self):
        directives = auth_directives()
        with tempfile.TemporaryDirectory(prefix="spark-studio-cookie-test-") as work:
            root = Path(work)
            root.chmod(0o755)
            (root / "index.html").write_text("synthetic Studio", encoding="utf-8")
            pw = subprocess.check_output(["openssl", "passwd", "-apr1", "-stdin"],
                                         input=b"synthetic-password\n", text=False).decode().strip()
            (root / "htpasswd").write_text("fixture:" + pw + "\n", encoding="utf-8")
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            conf = root / "nginx.conf"
            conf.write_text(f"""
pid {root}/nginx.pid;
error_log {root}/error.log;
events {{ worker_connections 32; }}
http {{
    access_log off;
    client_body_temp_path {root}/body;
    proxy_temp_path {root}/proxy;
    fastcgi_temp_path {root}/fastcgi;
    uwsgi_temp_path {root}/uwsgi;
    scgi_temp_path {root}/scgi;
    server {{
        listen 127.0.0.1:{port};
        location / {{
            {directives[0]}
            {directives[1].replace('/etc/nginx/.spark-studio.htpasswd',str(root/'htpasswd'))}
            root {root};
        }}
    }}
}}
""", encoding="utf-8")
            subprocess.run(["nginx", "-t", "-p", work, "-c", str(conf)], check=True,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            child = subprocess.Popen(["nginx", "-p", work, "-c", str(conf),
                                      "-g", "daemon off; master_process off;"],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            def request(headers=None):
                connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
                try:
                    connection.request("GET", "/index.html", headers=headers or {})
                    response = connection.getresponse()
                    cookie = response.getheader("Set-Cookie")
                    status = response.status
                    response.read()
                    return status, cookie
                finally:
                    connection.close()
            try:
                for _ in range(50):
                    try:
                        request()
                        break
                    except OSError:
                        time.sleep(0.1)
                else:
                    self.fail("isolated Nginx did not start")
                for cookie in [None, "spark_studio_session=" + TOKEN,
                               "prefix__Host-spark_studio_session=" + TOKEN,
                               "__Host-spark_studio_session=" + TOKEN + "x",
                               "__Host-spark_studio_session=" + "b" * 32]:
                    headers = {"Cookie": cookie} if cookie else {}
                    self.assertEqual(request(headers), (401, None))
                wrong_basic = base64.b64encode(b"fixture:wrong-password").decode()
                self.assertEqual(request({"Authorization": "Basic " + wrong_basic}), (401, None))
                good_basic = base64.b64encode(b"fixture:synthetic-password").decode()
                status, cookie = request({"Authorization": "Basic " + good_basic})
                self.assertEqual(status, 200)
                self.assertIsNone(cookie)
                for value in ["__Host-spark_studio_session=" + TOKEN,
                              "unrelated=x; __Host-spark_studio_session=" + TOKEN + "; other=x"]:
                    self.assertEqual(request({"Cookie": value}), (401, None))
                self.assertEqual(request(), (401, None))
            finally:
                child.terminate()
                child.wait(timeout=5)

if __name__ == "__main__":
    unittest.main()
