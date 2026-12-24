"""Fixed rejection categories must preserve fail-closed behavior."""
import socket
import sys
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy/document-scanner"))
import server
import worker


class RejectionReasons(unittest.TestCase):
    def test_antivirus_alert_categories(self):
        for output, expected in [
            (b"stdin: Win.Test.EICAR_HDB-1 FOUND\n", 461),
            (b"stdin: Heuristics.Limits.Exceeded.MaxFiles FOUND\n", 462),
            (b"stdin: Heuristics.Encrypted.Zip FOUND\n", 464),
            (b"no trustworthy alert\n", 422),
        ]:
            with self.subTest(expected=expected):
                self.assertEqual(worker.antivirus_rejection(output), expected)

    def test_parser_error_is_not_malware(self):
        with patch.object(worker, "isolated", return_value=(42, b"")):
            self.assertEqual(worker.inspect_payload(b"test", "csv", b"", time.monotonic()+10), 460)
            self.assertEqual(worker.inspect_payload(b"test", "zip", b"wrong", time.monotonic()+10), 463)
        with patch.object(worker, "isolated", return_value=(2, b"")):
            self.assertEqual(worker.inspect_payload(b"test", "csv", b"", time.monotonic()+10), 503)

    def test_antivirus_rejection_never_clean(self):
        with patch.object(worker, "isolated", return_value=(0, b"")), patch.object(
            worker, "antivirus", return_value=(1, b"stdin: Win.Test.EICAR_HDB-1 FOUND\n")
        ):
            self.assertEqual(worker.inspect_payload(b"test", "csv", b"", time.monotonic()+10), 461)

    def test_gateway_only_returns_fixed_reason_codes(self):
        for raw, expected, reason in [
            (b"460", 422, "FORMAT"),
            (b"461", 422, "MALWARE"),
            (b"462", 422, "SCAN_LIMIT"),
            (b"463", 422, "ARCHIVE_CONTENT"),
            (b"464", 422, "ENCRYPTED_CONTENT"),
            (b"422", 422, "CONTENT"),
            (b"499", 503, None),
        ]:
            with self.subTest(raw=raw):
                reader, writer = socket.socketpair()
                def answer():
                    with writer:
                        writer.recv(128)
                        writer.sendall(raw)
                t = threading.Thread(target=answer)
                t.start()
                verdict = {}
                self.assertEqual(server.exchange(reader, b"hello", "txt", verdict=verdict), expected)
                t.join(2)
                self.assertEqual(verdict.get("code"), reason)
                self.assertNotIn("status", verdict)


if __name__ == "__main__":
    unittest.main()
