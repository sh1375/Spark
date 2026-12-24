"""Kernel limits, process-group timeout and two-pass scan orchestration."""
import io
import struct
import signal
import socket
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/document-scanner"))
import worker
import server


class Limits(unittest.TestCase):
    def test_availability_is_not_a_verdict(self):
        for reply, status in [(b"ready", 200), (b"error", 503), (b"200", 503), (b"", 503)]:
            conn, peer = socket.socketpair()
            handler = Mock(path="/availability", wfile=io.BytesIO())
            listener = Mock()
            listener.accept.return_value = (conn, None)
            with conn, peer, patch.object(server, "listener", listener, create=True), patch.object(
                Path, "read_text", return_value="csv png"
            ):
                peer.settimeout(1)
                peer.sendall(reply)
                peer.shutdown(socket.SHUT_WR)
                server.Handler.do_GET(handler)
                self.assertEqual(peer.recv(12), struct.pack("!I8s", 0, b"status"))
                handler.send_response.assert_called_once_with(status)
                self.assertEqual(handler.wfile.getvalue(), b'["csv", "png"]' if status == 200 else b"")

    def test_busy(self):
        gateway = server.InternalServer.__new__(server.InternalServer)
        with gateway.slot:
            conn, peer = socket.socketpair()
            with conn, peer:
                peer.settimeout(1)
                gateway.process_request(conn, None)
                self.assertTrue(peer.recv(256).startswith(b"HTTP/1.1 503"))

    def test_cpu_exhaustion(self):
        code, _ = worker.isolated([sys.executable, "-I", "-c", "while True: pass"], b"", 25)
        self.assertEqual(code, -signal.SIGKILL)

    def test_wall(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            worker.isolated([sys.executable, "-I", "-c", "import time;time.sleep(30)"], b"", 0.3)
        with patch.object(worker, "isolated", side_effect=subprocess.TimeoutExpired("parser", 12)):
            self.assertEqual(worker.scan(b"sample", "txt", {}), 503)

    def test_profiles(self):
        for path, expected in [("/usr/local/bin/clamscan", 30), ("/usr/bin/clamscan", 30),
                               ("/tmp/clamscan", 10)]:
            out = subprocess.check_output([sys.executable, "-c",
                "import sandbox,resource,sys; sandbox.limits(sys.argv[1]);"
                "print(resource.getrlimit(resource.RLIMIT_CPU)[1])", path], cwd=worker.ROOT)
            self.assertEqual(int(out), expected)

    def test_locked(self):
        clean = (0, b"stdin: OK")
        clear = b"PK\x03\x04payload"
        for first, last, expected in [(clean, clean, 200), ((-9,b""), clean, 503),
                                      (clean, (1,b"FOUND"), 422), (clean, (0,b""), 503)]:
            with patch.object(worker, "isolated", side_effect=[(0,clear), first, last]) as run:
                self.assertEqual(worker.scan(b"sealed", "zip", {}, b"sample"), expected)
                calls = run.call_args_list
                self.assertEqual(calls[1].args[1:], (clear, 32))
                self.assertIn("--alert-encrypted=yes", calls[1].args[0])
                if first == clean:
                    self.assertEqual(calls[2].args[1:], (b"sealed", 32))
                    self.assertIn("--alert-encrypted=no", calls[2].args[0])
                else:
                    self.assertEqual(len(calls), 2)

    def test_deadline(self):
        with patch.object(worker.time, "monotonic", side_effect=[0, 0, 77]), patch.object(
            worker, "isolated", return_value=(0,b"")
        ) as run:
            self.assertEqual(worker.scan(b"sample", "txt", {}), 503)
            self.assertEqual(run.call_count, 1)


if __name__ == "__main__":
    unittest.main()
