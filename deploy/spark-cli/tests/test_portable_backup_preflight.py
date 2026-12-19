from hashlib import sha256
import json
from pathlib import Path
import stat
import tempfile
import unittest
import warnings
import zipfile

from portable_backup_preflight import PAYLOADS, SCHEMA, inspect_backup


class PortableBackupPreflightTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.archive = Path(directory.name) / "backup.zip"
        self.payload = {name: name.encode() for name in sorted(PAYLOADS)}
        self.manifest = {
            "schema": SCHEMA, "snapshot_id": "test_only", "spark_commit": "a" * 40,
            "files": {name: {"bytes": len(data), "sha256": sha256(data).hexdigest()}
                      for name, data in self.payload.items()},
        }

    def write_zip(self, extras=(), raw_manifest=None):
        with warnings.catch_warnings(), zipfile.ZipFile(self.archive, "w", zipfile.ZIP_DEFLATED) as out:
            warnings.simplefilter("ignore", UserWarning)
            out.writestr("manifest.json", raw_manifest if raw_manifest is not None else json.dumps(self.manifest))
            for name, data in [*self.payload.items(), *extras]:
                out.writestr(name, data)

    def test_valid_integrity_is_not_restore_authorization(self):
        self.write_zip()
        before = self.archive.read_bytes()
        result = inspect_backup(self.archive, 1024)
        self.assertEqual(result["payload_bytes"], sum(map(len, self.payload.values())))
        self.assertFalse(result["restore_ready"])
        self.assertEqual(self.archive.read_bytes(), before)
        self.assertEqual(list(self.archive.parent.iterdir()), [self.archive])

    def test_wrong_checksum_fails(self):
        self.manifest["files"]["database.dump"]["sha256"] = "0" * 64
        self.write_zip()
        with self.assertRaisesRegex(ValueError, "integrity check failed"):
            inspect_backup(self.archive, 1024)

    def test_missing_storage_fails(self):
        del self.payload["storage.tar"]
        self.write_zip()
        with self.assertRaisesRegex(ValueError, "ZIP entries"):
            inspect_backup(self.archive, 1024)

    def test_duplicate_path_fails(self):
        self.write_zip(extras=(("runtime.tar", self.payload["runtime.tar"]),))
        with self.assertRaisesRegex(ValueError, "ZIP entries"):
            inspect_backup(self.archive, 1024)

    def test_unexpected_path_is_not_written(self):
        self.write_zip(extras=(("../runtime.tar", b"fixture"),))
        with self.assertRaisesRegex(ValueError, "ZIP entries"):
            inspect_backup(self.archive, 1024)

    def test_symlink_entry_fails(self):
        item = zipfile.ZipInfo("runtime.tar")
        item.create_system = 3
        item.external_attr = (stat.S_IFLNK | 0o777) << 16
        data = self.payload.pop("runtime.tar")
        self.write_zip(extras=((item, data),))
        with self.assertRaisesRegex(ValueError, "entry type"):
            inspect_backup(self.archive, 1024)

    def test_size_cap_fails(self):
        self.write_zip()
        with self.assertRaisesRegex(ValueError, "size ceiling"):
            inspect_backup(self.archive, 1)

    def test_duplicate_manifest_key_fails(self):
        self.write_zip(raw_manifest='{"schema": "first", "schema": "second"}')
        with self.assertRaisesRegex(ValueError, "duplicate manifest field"):
            inspect_backup(self.archive, 1024)
