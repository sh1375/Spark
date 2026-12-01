import os
import subprocess
import tempfile
import unittest
from pathlib import Path

CLI = Path(__file__).resolve().parents[1]

class BootstrapStatusTests(unittest.TestCase):
    def run_status(self, result, code=0):
        with tempfile.TemporaryDirectory() as folder:
            mock = Path(folder) / 'docker'
            mock.write_text('#!/bin/bash\n[[ "$*" == *"BEGIN READ ONLY"* ]] || exit 91\nprintf "%s" "$MOCK_RESULT"\nexit "$MOCK_CODE"\n')
            mock.chmod(0o755)
            env = dict(os.environ, PATH=folder + ':' + os.environ['PATH'], MOCK_RESULT=result, MOCK_CODE=str(code))
            return subprocess.run(['bash', '-c', 'source "$1"; security_bootstrap_status', '_', str(CLI / 'lib/admin.sh')], env=env, text=True, capture_output=True)

    def test_empty_database_requires_operator_review(self):
        result = self.run_status('0|0|0|0\n')
        self.assertEqual(result.returncode, 0)
        self.assertIn('OPERATOR_REVIEW_REQUIRED', result.stdout)

    def test_existing_inactive_security_admin_prevents_initial_setup(self):
        result = self.run_status('1|0|0|0\n')
        self.assertEqual(result.returncode, 0)
        self.assertIn('NOT_FIRST_INSTALL', result.stdout)

    def test_existing_history_prevents_initial_setup(self):
        result = self.run_status('0|0|0|1\n')
        self.assertEqual(result.returncode, 0)
        self.assertIn('NOT_FIRST_INSTALL', result.stdout)

    def test_existing_admin_requires_review_of_existing_management(self):
        result = self.run_status('0|0|1|0\n')
        self.assertEqual(result.returncode, 0)
        self.assertIn('NOT_FIRST_INSTALL', result.stdout)

    def test_database_failure_is_not_readiness(self):
        result = self.run_status('', 1)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('OPERATOR_REVIEW_REQUIRED', result.stdout)

    def test_malformed_result_fails_closed(self):
        result = self.run_status('0|0|0|0\n0|0|0|0\n')
        self.assertNotEqual(result.returncode, 0)

    def test_provisioning_uses_automatic_audit_reason(self):
        source = (CLI / 'lib/admin.sh').read_text(encoding='utf-8')
        provision = source.split('security_first_admin_provision() {', 1)[1]
        self.assertNotRegex(provision, r'\bread\b[^\n]*\breason\b')
        self.assertIn("reason='Initial Security Admin provisioning through SPARK Manager.'", provision)
        self.assertIn('change_reason=$reason', provision)
        self.assertIn('read -r approval', provision)
        self.assertIn('[[ "$approval" == "PROVISION $host $candidate" ]]', provision)

if __name__ == '__main__':
    unittest.main()
