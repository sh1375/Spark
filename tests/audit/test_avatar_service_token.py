import importlib.util
import pathlib
import tempfile
import unittest
import uuid
import json
import os

root=pathlib.Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('issuer',root/'deploy/security/issue_avatar_service_token.py')
issuer=importlib.util.module_from_spec(spec); spec.loader.exec_module(issuer)

class AvatarTokenTest(unittest.TestCase):
    def test_scoped_signed_short_lived(self):
        key='test-signing-key-only-32-characters'
        subject=str(uuid.uuid4())
        token=issuer.mint(key,subject,1234567)
        other=issuer.mint(key,subject,1234567)
        h,p,s=token.split('.')
        body=json.loads(issuer.decode(p))
        self.assertEqual(body['role'],'spark_avatar_worker')
        self.assertEqual(body['sub'],subject)
        self.assertEqual(body['exp']-body['iat'],300)
        self.assertEqual(s,issuer.signature(key,h+'.'+p))
        self.assertNotEqual(token,other)
        self.assertNotIn(key,token)
        with self.assertRaises(ValueError): issuer.mint('short',subject,1234567)
        with self.assertRaises(ValueError): issuer.mint(key,'invalid',1234567)

    @unittest.skipUnless(os.geteuid()==0,'root required for production ownership test')
    def test_atomic_private_rotation(self):
        with tempfile.TemporaryDirectory() as tmp:
            d=pathlib.Path(tmp)/'token'
            d.mkdir(mode=0o750); os.chown(d,0,65532); d.chmod(0o750)
            issuer.atomic_token(d,'one')
            self.assertEqual((d/'token.jwt').read_text(),'one\n')
            self.assertEqual((d/'token.jwt').stat().st_mode & 0o777,0o640)
            issuer.atomic_token(d,'two')
            self.assertEqual((d/'token.jwt').read_text(),'two\n')
            d.chmod(0o777)
            with self.assertRaises(ValueError): issuer.atomic_token(d,'rejected')
            self.assertEqual((d/'token.jwt').read_text(),'two\n')
