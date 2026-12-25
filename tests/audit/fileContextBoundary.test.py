import importlib.util
import pathlib
import unittest
p=pathlib.Path(__file__).resolve().parents[2]/"deploy/spark-cli/lib/browser-cors.py"
spec=importlib.util.spec_from_file_location("browser_cors",p)
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

BASE='''server {
    add_header Content-Security-Policy "default-src 'self'" always;
    location ^~ /storage/v1/ {
        proxy_pass http://127.0.0.1:8000;
    }
}
'''
class Context(unittest.TestCase):
    def test_sandbox_preserves_existing_csp_and_is_idempotent(self):
        new,count=m.render(BASE,"https://spark.example")
        self.assertEqual(count,1)
        self.assertIn('add_header Content-Security-Policy "default-src',new)
        self.assertIn('^/storage/v1/(object|render/image)/',new)
        self.assertIn('^/storage/v1/object/upload/sign/portal-assets(/|$)',new)
        self.assertIn("sandbox; default-src 'none'; script-src 'none'",new)
        self.assertIn('add_header Content-Security-Policy $spark_storage_context always;',new)
        self.assertEqual(m.render(new,"https://spark.example")[0],new)
    def test_refuse_storage_location_header_override(self):
        bad=BASE.replace('proxy_pass','add_header X-Test bad;\n        proxy_pass')
        with self.assertRaisesRegex(ValueError,"Storage location"):
            m.render(bad,"https://spark.example")
if __name__=="__main__":unittest.main()
