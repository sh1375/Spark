"""Synthetic encrypted archives. Test fixture password only."""

import io, subprocess, tempfile, sys, zipfile, unittest
from pathlib import Path

parser = Path("deploy/document-scanner/inspect_file.py").resolve()


class Locked(unittest.TestCase):
    def test_locked(self):
        for name, value, success in [
            ("values.csv", b"item,amount\nbalance,-123.50\n", True),
            ("bad.exe", b"MZ", False),
            ("note.txt", b"MZwrong", False),
        ]:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as work:
                root = Path(work)
                (root / name).write_bytes(value)
                subprocess.run(
                    ["zip", "-q", "-P", "synthetic", "test.zip", name],
                    cwd=root,
                    check=True,
                )
                data = (root / "test.zip").read_bytes()
                for key in [None, b"wrong", b"synthetic"]:
                    cmd = [sys.executable, str(parser), "zip"]
                    if key:
                        cmd.append("locked")
                    result = subprocess.run(
                        cmd,
                        input=(bytes([len(key)]) + key if key else b"") + data,
                        capture_output=True,
                        timeout=10,
                    )
                    if key == b"synthetic" and success:
                        self.assertEqual(result.returncode, 0)
                        with zipfile.ZipFile(io.BytesIO(result.stdout)) as z:
                            self.assertEqual(z.read(z.namelist()[0]), value)
                    else:
                        self.assertEqual(result.returncode, 42)


if __name__ == "__main__":
    unittest.main()
