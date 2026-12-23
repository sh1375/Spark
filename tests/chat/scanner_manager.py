"""Offline Manager contracts. Real OpenSSL, synthetic CVDs, mocked Docker."""

import json, subprocess, sys, tempfile, time, unittest, os
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/document-scanner"))
import bundle, manager, database


class Release(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.mount = self.root / "functions"
        (self.mount / "main").mkdir(parents=True)
        self.source = self.root / "incoming"
        self.source.mkdir()
        self.key = self.root / "key"
        self.public = self.root / "pub"
        self.image = "sha256:" + "1" * 64
        manager.run(
            "openssl",
            "genpkey",
            "-algorithm",
            "EC",
            "-pkeyopt",
            "ec_paramgen_curve:P-256",
            "-out",
            self.key,
        )
        manager.run("openssl", "pkey", "-in", self.key, "-pubout", "-out", self.public)
        self.release(1)

    def release(self, version):
        for name in bundle.ASSETS:
            (self.source / name).write_text("txt" if name == "enabled" else "fixture")
        m = dict(
            schema="spark-scanner-v1",
            version=version,
            image=self.image,
            sha256={n: bundle.digest(self.source / n) for n in bundle.ASSETS},
        )
        (self.source / "manifest.json").write_text(json.dumps(m))
        manager.run(
            "openssl",
            "dgst",
            "-sha256",
            "-sign",
            self.key,
            "-out",
            self.source / "manifest.sig",
            self.source / "manifest.json",
        )

    def test_authenticity(self):
        self.assertEqual(bundle.validate(self.source, self.public)["version"], 1)
        with self.assertRaises(ValueError):
            bundle.validate(self.source, self.public, 1)
        (self.source / "image.tar").write_text("altered")
        with self.assertRaises(ValueError):
            bundle.validate(self.source, self.public)
        (self.source / "manifest.sig").write_text("invalid")
        with self.assertRaises(subprocess.CalledProcessError):
            bundle.validate(self.source, self.public)

    def test_clock(self):
        database.fresh({"timestamp": int(time.time())})
        for age in (-3600, 604800):
            with self.assertRaises(ValueError):
                database.fresh({"timestamp": int(time.time()) - age})

    def test_unsigned_database(self):
        with self.assertRaises(subprocess.CalledProcessError), patch.object(
            database.subprocess,
            "run",
            side_effect=subprocess.CalledProcessError(1, "sigtool"),
        ):
            db = self.root / "db"
            db.mkdir()
            for n in database.FILES:
                (db / n).write_text("invalid")
            database.verify(db)

    def test_upgrade(self):
        real = manager.run

        def run(*cmd, **kwargs):
            if cmd[0] != "docker":
                return real(*cmd, **kwargs)
            self.assertNotIn("pull", cmd)
            if "image" in cmd and "inspect" in cmd:
                return self.image
            if "network" in cmd:
                return "true"
            if "exec" in cmd:
                return json.dumps({"timestamp": int(time.time())})
            if "up" in cmd and "sparkscan3" in cmd:
                raise RuntimeError("unhealthy")
            return ""

        def act(action):
            manager.main(action, "edge", self.mount, self.source)

        prev = os.umask(0o077)
        self.addCleanup(os.umask, prev)
        with patch.object(manager, "ROOT", self.root / "state"), patch.object(
            manager, "KEY", self.public
        ), patch.object(manager, "run", run), patch.object(manager.os, "chown"):
            active = self.mount / "main/scanner.json"
            act("install")
            tls = manager.ROOT / "1/tls"
            real(
                "openssl",
                "verify",
                "-verify_hostname",
                "spark-scan-1",
                "-CAfile",
                tls / "ca.crt",
                tls / "server.crt",
            )
            self.release(2)
            act("database")
            self.assertEqual(json.loads(active.read_text())["host"], "spark-scan-2")
            self.release(3)
            with self.assertRaises(RuntimeError):
                act("update")
            self.assertEqual(json.loads(active.read_text())["host"], "spark-scan-2")
            act("rollback")
            self.assertEqual(json.loads(active.read_text())["host"], "spark-scan-1")
            self.release(2)
            with self.assertRaises(ValueError):
                act("update")


if __name__ == "__main__":
    unittest.main()
