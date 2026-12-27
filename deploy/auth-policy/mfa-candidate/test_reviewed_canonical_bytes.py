"""Synthetic extractor test, not a live database or export."""
import hashlib
import unittest
from unittest.mock import patch
import extract_sms_reviewed_canonical as target

class ReviewedBytes(unittest.TestCase):
    def test_exact_variants_only(self):
        name="private.synthetic"
        raw=b"CREATE OR REPLACE FUNCTION private.synthetic()\nAS $function$\r\nBEGIN\r\nEND;\r\n$function$"
        normalized=raw.replace(b"\r\n",b"\n")
        third=raw.replace(b"BEGIN\r\n",b"BEGIN\n")
        digest=lambda value: hashlib.sha256(value).hexdigest()
        with patch.object(target,"EXPECTED",{name:digest(normalized)}), patch.object(target,"RAW_EXPECTED",{name:digest(raw)}):
            self.assertEqual(target.extract(raw+b";\n"), raw+b";\n")
            self.assertEqual(target.extract(normalized+b";\n"),normalized+b";\n")
            with self.assertRaises(ValueError):
                target.extract(third)
            with self.assertRaises(ValueError):
                target.extract(raw.replace(b"BEGIN",b"MUTATED"))
            with self.assertRaises(ValueError):
                target.extract(raw+raw)
            sql=target.restore_sql(raw)
            self.assertIn(raw.hex().encode(),sql)
            self.assertIn(digest(raw).encode(),sql)
            self.assertIn(b"missing disposable SMS fixture marker",sql)
            self.assertIn(b"restored definition byte fingerprint mismatch",sql)
            self.assertNotIn(raw,sql)

if __name__=="__main__":
    unittest.main()
