"""Actual kernel seccomp and local IPC, without a Docker daemon."""

import json, hashlib, sys, tempfile, socket, threading, struct, unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/document-scanner"))
import worker, server


class Sandbox(unittest.TestCase):
    def test_denials(self):
        code, _ = worker.isolated(
            [
                sys.executable,
                "-I",
                "-c",
                """
import socket, sys
for kind in (socket.AF_INET,socket.AF_INET6,socket.AF_UNIX):
    try: socket.socket(kind)
    except PermissionError: continue
    sys.exit(1)
""",
            ],
            b"",
            5,
        )
        self.assertEqual(code, 0)

    def test_parser(self):
        deps = [s for s in sys.path if s and (Path(s) / "pikepdf").is_dir()]
        script = f"import sys,runpy;sys.path[:0]={deps!r};runpy.run_path({str(worker.ROOT/'inspect_file.py')!r},run_name='__main__')"
        for data, expected in [(b"healthy document", 0), (b"MZinvalid", 42)]:
            code, _ = worker.isolated(
                [sys.executable, "-I", "-c", script, "txt"], data, 10
            )
            self.assertEqual(code, expected)

    def test_frames(self):
        for result, expected in [
            (b"200", 503),
            (
                b"200"
                + json.dumps(
                    {
                        "sha256": hashlib.sha256(b"hello").hexdigest(),
                        "status": "clean",
                        "encrypted": False,
                    }
                ).encode(),
                200,
            ),
            (b"422", 422),
            (b"", 503),
            (b"20", 503),
            (b"500", 503),
        ]:
            gateway, peer = socket.socketpair()
            with gateway, peer:
                peer.sendall(result)
                peer.shutdown(socket.SHUT_WR)
                self.assertEqual(server.exchange(gateway, b"hello", "txt"), expected)
                self.assertEqual(
                    peer.recv(18), struct.pack("!I8s", 5, b"txt") + b"\0hello"
                )

    def test_ipc(self):
        with tempfile.TemporaryDirectory() as d, socket.socket(
            socket.AF_UNIX
        ) as listener:
            server.listener = listener
            path = d + "/test.sock"
            listener.bind(path)
            listener.listen(1)
            listener.settimeout(0.2)

            def connect():
                with socket.socket(socket.AF_UNIX) as client:
                    client.connect(path)
                    req = client.recv(18, socket.MSG_WAITALL)
                    if req == struct.pack("!I8s", 5, b"txt") + b"\0hello":
                        client.sendall(
                            b"200"
                            + json.dumps(
                                {
                                    "sha256": hashlib.sha256(b"hello").hexdigest(),
                                    "status": "clean",
                                    "encrypted": False,
                                }
                            ).encode()
                        )

            t = threading.Thread(target=connect)
            t.start()
            self.assertEqual(server.scan(b"hello", "txt", probe=True), 200)
            t.join()
            with self.assertRaises(TimeoutError):
                server.scan(b"hello", "txt", probe=True)


if __name__ == "__main__":
    unittest.main()
