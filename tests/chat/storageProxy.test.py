"""Rendered and upgraded Nginx routes, with an optional isolated Nginx server."""
import os,re,tempfile,subprocess,unittest,time,http.client,ssl,socket
from pathlib import Path
LIB=Path('deploy/spark-cli/lib')
class StorageProxy(unittest.TestCase):
 def test_templates(self):
  for name in ('install-platform-b','airgap-ip','airgap-waf','installation-universal-base','same-origin'):
   text=(LIB/(name+'.sh')).read_text()
   for path in ('^~ /storage/v1/','= /functions/v1/chat-attachment-upload'):
    blocks=re.findall('location '+re.escape(path)+r'\s*\{([^{}]*)\}',text)
    self.assertTrue(blocks,name)
    for block in blocks:self.assertEqual(block.count('client_max_body_size 50m;'),1,name)
   for block in re.findall(r'location \^~ /functions/v1/ \{([^{}]*)\}',text):
    self.assertNotIn('client_max_body_size',block)
  self.assertIn('location /storage/v1/ {{ client_max_body_size 50m;',Path('deploy/spark-cli/roles/reverse_proxy/config.py').read_text())
 def test_upgrade(self):
  with tempfile.TemporaryDirectory() as tmp:
   root=Path(tmp);file=root/'spark'
   file.write_text('''server {
    listen 443 ssl;
    server_name chat.invalid;
    root /var/www/spark;
    location / {
        try_files $uri /index.html;
    }
}
server {
    listen 80;
    server_name api.invalid;
    location ^~ /storage/v1/ {
        proxy_pass http://127.0.0.1:8000;
    }
}
''')
   def patch():
    subprocess.run(['bash','-c','source deploy/spark-cli/lib/same-origin.sh; APP_DOMAIN=chat.invalid spark_same_origin_patch_nginx_file "$1"','test',str(file)],check=True)
   patch();rendered=file.read_text()
   self.assertEqual(rendered.count('client_max_body_size 50m;'),3)
   self.assertEqual(rendered.count('proxy_read_timeout 130s;'),1)
   file.write_text(rendered.replace('        client_max_body_size 50m;\n','').replace('    location = /functions/v1/chat-attachment-upload {','    location = /functions/v1/chat-attachment-upload {\n        client_max_body_size 50m;'))
   patch();patch();self.assertEqual(rendered,file.read_text())
   if 'NGINX_TEST_BIN' not in os.environ:return
   ports=[]
   for _ in range(3):
    with socket.socket() as sock:
     sock.bind(('127.0.0.1',0));ports.append(sock.getsockname()[1])
   app,api,up=ports
   subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1','-keyout',str(root/'key'),'-out',str(root/'cert')],check=True,stderr=subprocess.DEVNULL)
   servers=rendered.replace('listen 443 ssl;',f'listen 127.0.0.1:{app} ssl; ssl_certificate cert; ssl_certificate_key key;').replace('listen 80;',f'listen 127.0.0.1:{api};').replace('127.0.0.1:8000',f'127.0.0.1:{up}')
   conf='''worker_processes 1; daemon off; pid nginx.pid; error_log error.log; events {}
http {
 access_log off;
 client_body_temp_path body; proxy_temp_path proxy; fastcgi_temp_path fcgi; uwsgi_temp_path uwsgi; scgi_temp_path scgi;
 map $http_upgrade $spark_connection_upgrade { default upgrade; }
 limit_req_zone $binary_remote_addr zone=spark_auth_limit:1m rate=10r/s;
''' +servers + f'server {{ listen 127.0.0.1:{up}; client_max_body_size 50m; return 403; }} }}'
   (root/'nginx.conf').write_text(conf)
   command=[os.environ['NGINX_TEST_BIN'],'-p',tmp,'-c','nginx.conf','-e','stderr']
   subprocess.run(command+['-t'],check=True)
   proc=subprocess.Popen(command)
   try:
    time.sleep(.25)
    for port,host in [(app,'chat.invalid'),(api,'api.invalid')]:
     for path in ['/storage/v1/object/chat-attachments/example']+(['/functions/v1/chat-attachment-upload','/functions/v1/other'] if port==app else []):
      conn=http.client.HTTPSConnection('127.0.0.1',port,context=ssl.create_default_context(cafile=str(root/'cert')),timeout=8) if port==app else http.client.HTTPConnection('127.0.0.1',port,timeout=8)
      conn.request('POST',path,b'x'*1663789,{'Host':host})
      self.assertEqual(conn.getresponse().status,413 if path.endswith('/other') else 403)
      conn.close()
   finally:proc.terminate();proc.wait()
if __name__=='__main__':unittest.main()
