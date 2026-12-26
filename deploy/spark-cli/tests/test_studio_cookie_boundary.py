import base64
import http.client
import os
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
# Fixed bcrypt cost-10 hash solely for the public synthetic fixture password.
BCRYPT_FIXTURE = "$2b$10$6fdhy6jVnZobT9mBN0B3zOw8edQiTMfjlI6qFajwN12o.06j1Erga"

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
        self.assertIn('htpasswd -n -i -B -C 10', source)
        self.assertNotIn("openssl passwd -apr1", source)
        wrapper = source[source.index("write_nginx_production() {"):]
        self.assertLess(wrapper.index("ensure_studio_basic_auth_material || return 1"), wrapper.index("write_nginx_production_session_base || return 1"))

    def test_bcrypt_failure_preserves_legacy_file_and_success_reuses_password(self):
        source = SOURCE.read_text(encoding="utf-8")
        material = source[source.index("ensure_studio_basic_auth_material() {"):source.index("remove_studio_session_material() {")]
        script = r"""
set -e
CONFIG_DIR="$1"
SUPABASE_ROOT="$1"
STUDIO_HTPASSWD_FILE="$1/htpasswd"
mode="$2"
env_get() {
  case "$2" in
    DASHBOARD_USERNAME) printf fixture ;;
    DASHBOARD_PASSWORD)
      if [[ "$mode" == long ]]; then printf '%073d' 0; else printf synthetic-password; fi ;;
  esac
}
spark_dashboard_username_valid() { [[ "$1" == fixture ]]; }
fail() { printf '%s\n' "$*" >&2; }
command() {
  if [[ "$*" == "-v htpasswd" && "$mode" == missing ]]; then return 1; fi
  builtin command "$@"
}
htpasswd() {
  [[ "$*" == "-n -i -B -C 10 fixture" ]] || return 9
  read -r password
  [[ "$password" == synthetic-password ]] || return 9
  case "$mode" in
    fail) return 1 ;;
    weak) printf '%s\n' 'fixture:$apr1$synthetic-legacy' ;;
    *) printf 'fixture:%s\n' "$BCRYPT_FIXTURE" ;;
  esac
}
chown() { [[ "$1" == root:www-data ]]; } # rootless test fixture only
""" + material + "\nensure_studio_basic_auth_material"
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "htpasswd"
            legacy = b"fixture:$apr1$synthetic-legacy\n"
            env = dict(os.environ, BCRYPT_FIXTURE=BCRYPT_FIXTURE)
            for mode in ("missing", "fail", "weak", "long"):
                path.write_bytes(legacy)
                result = subprocess.run(["bash", "-c", script, "fixture", work, mode], env=env, capture_output=True)
                self.assertNotEqual(result.returncode, 0, mode)
                self.assertEqual(path.read_bytes(), legacy)
            result = subprocess.run(["bash", "-c", script, "fixture", work, "success"], env=env, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(path.read_text(), "fixture:" + BCRYPT_FIXTURE + "\n")
            self.assertEqual(path.stat().st_mode & 0o777, 0o640)

    def test_secret_generation_does_not_evaluate_command_strings(self):
        install = (SOURCE.parent / "install-base.sh").read_text(encoding="utf-8")
        material = install[install.index("ensure_fresh_secret() {"):install.index("ensure_internal_identifier() {")]
        self.assertNotIn("eval ", material)
        calls = [line.strip() for line in install.splitlines() if line.strip().startswith("ensure_fresh_secret ")]
        self.assertEqual(len(calls), 12)
        self.assertTrue(all(re.fullmatch(r"ensure_fresh_secret [A-Z0-9_]+ -(?:hex|base64) \d+ \|\| return 1", line) for line in calls))
        script = r"""
set -e
SUPABASE_ROOT="$1"
env_get() { printf default; }
is_placeholder_value() { return 0; }
env_set() { printf '%s' "$3" >"$1"; }
""" + material + "\nensure_fresh_secret SECRET -hex 16"
        with tempfile.TemporaryDirectory() as work:
            result = subprocess.run(["bash", "-c", script, "fixture", work], capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            actual = (Path(work) / ".env").read_text()
            self.assertRegex(actual, r"^[0-9a-f]{32}$")
            rejected = script.replace("SECRET -hex 16", "SECRET 'bad; false' 16")
            result = subprocess.run(["bash", "-c", rejected, "fixture", work], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual((Path(work) / ".env").read_text(), actual)

    @unittest.skipUnless(shutil.which("nginx"), "requires local nginx")
    def test_actual_nginx_auth_cookie_boundary(self):
        directives = auth_directives()
        with tempfile.TemporaryDirectory(prefix="spark-studio-cookie-test-") as work:
            root = Path(work)
            root.chmod(0o755)
            (root / "index.html").write_text("synthetic Studio", encoding="utf-8")
            (root / "htpasswd").write_text("fixture:" + BCRYPT_FIXTURE + "\n", encoding="utf-8")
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
