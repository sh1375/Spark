"""Disposable PostgreSQL + PostgREST integration. Run from repository root as non-root."""
import json, os, secrets, socket, subprocess, tempfile, time, unittest, urllib.request, urllib.error
from pathlib import Path
import jwt
import psycopg

a = '11111111-1111-4111-8111-111111111111'
d = '22222222-2222-4222-8222-222222222222'


def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


class API(unittest.TestCase):
    def test_reload(self):
        root = self.enterContext(tempfile.TemporaryDirectory())
        dbport, apiport = port(), port()
        url = f'postgresql://postgres@127.0.0.1:{dbport}/postgres'
        subprocess.run(['initdb','-D',root,'-U','postgres','--auth=trust'],check=True,stdout=subprocess.DEVNULL)

        def start(args, **env):
            proc = subprocess.Popen(args,env=dict(os.environ,**env), stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            self.addCleanup(proc.wait,5)
            self.addCleanup(proc.terminate)

        start(['postgres','-D',root,'-p',str(dbport),'-h','127.0.0.1','-c','unix_socket_directories='])
        for _ in range(60):
            try:
                db = self.enterContext(psycopg.connect(url, autocommit=True))
                break
            except psycopg.OperationalError:
                time.sleep(.1)
        else:
            self.fail('test database unavailable')
        fixture = Path('tests/chat/attachment_controls.mjs').read_text().split('await run(`')[1].split('`);')[0]
        db.execute(fixture.replace('${a}',a).replace('${d}',d))
        db.execute("""alter table profiles add is_security_admin boolean default false, add account_status text default 'ACTIVE';
        update profiles set is_security_admin=true, is_admin=false;""")
        migrations = Path('supabase/migrations')
        for version in ('20261223220000','20261223230000','20261224090000','20261224120000'):
            db.execute(next(migrations.glob(version+'*.sql')).read_text())
        key = secrets.token_hex(32)
        start(['postgrest'], PGRST_DB_URI=url, PGRST_SERVER_HOST='127.0.0.1',
              PGRST_SERVER_PORT=str(apiport), PGRST_DB_ANON_ROLE='anon', PGRST_JWT_SECRET=key)

        def call(name, body, role='service_role'):
            token = jwt.encode({'role':role,'exp':int(time.time())+120},key,algorithm='HS256')
            req = urllib.request.Request(f'http://127.0.0.1:{apiport}/rpc/spark_attachment_'+name,
                json.dumps(body).encode(),{'Authorization':'Bearer '+token,'Content-Type':'application/json'})
            try:
                with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=3) as r:
                    return r.status,json.load(r)
            except urllib.error.HTTPError as e:
                return e.code,json.load(e)

        dest = dict(a=a,d=d,room=False)
        read = dict(a=a,changes=None,reason=None)
        for _ in range(60):
            try:
                before = call('effective',dest)
                if before[0] == 503: time.sleep(.1); continue
                break
            except urllib.error.URLError:
                time.sleep(.1)
        self.assertEqual(before[1]['code'],'PGRST202')
        with db.transaction():
            db.execute(next(migrations.glob('20261224160000*.sql')).read_text())
            self.assertEqual(call('effective',dest)[0],404)
        for _ in range(60):
            result = call('effective',dest)
            if result[0] != 404: break
            time.sleep(.1)
        self.assertEqual(result[1]['message'],'DISABLED')
        # Exercise the actual Manager probe against loopback without Kong.
        script = Path('deploy/spark-cli/lib/database.sh').read_text().split('spark_attachment_api_ready() {')[1].split("python3 -c '")[1].split("\n'")[0]
        script = script.replace('127.0.0.1:8000/rest/v1', f'127.0.0.1:{apiport}').replace('+ 30', '+ 3')
        token = jwt.encode({'role':'service_role','exp':int(time.time())+120},key,algorithm='HS256')
        import sys
        subprocess.run([sys.executable,'-c',script],input=token.encode(),check=True)
        self.assertEqual(call('config',read)[0],200)
        self.assertIn(call('config',read,'authenticated')[0],(403,404))
        self.assertEqual(call('config',dict(read,a=d))[0],403)
        db.execute("update profiles set is_admin=true,is_security_admin=false")
        self.assertEqual(call('config',read)[0],403)
        db.execute("update profiles set is_security_admin=true,account_status='BLOCKED'")
        self.assertEqual(call('config',read)[0],403)
        db.execute("update profiles set account_status='ACTIVE'")
        def save(rev,**kw):
            return call('config',dict(read,changes=dict(revision=rev,**kw),reason='test'))[0]
        self.assertEqual(save(1,enabled=True),200)
        self.assertEqual(call('effective',dest)[1]['message'],'STOPPED')
        self.assertEqual(save(1,stopped=False),409)
        self.assertEqual(save(2,stopped=False,archives=True),200)
        self.assertEqual(set(call('effective',dest)[1]),{'kinds','encrypted','maxBytes'})
        claim = dict(dest, k='archive',n=893,addr='127.0.0.1',request_id=d,locked=True)
        self.assertEqual(call('claim',claim)[1]['message'],'ENCRYPTED')
        self.assertEqual(call('claim',dict(claim,locked=False,n=52428801))[0],413)
        self.assertEqual(save(3,documents=False),200)
        self.assertEqual(call('claim',dict(claim,k='document',locked=False))[1]['message'],'KIND')
        self.assertEqual(save(4,direct=False),200)
        self.assertEqual(call('effective',dest)[1]['message'],'DESTINATION')
        self.assertEqual(call('read',dict(a=a,object_path='missing'))[1]['code'],'P0002')


if __name__ == '__main__':
    unittest.main()
