"""Target-version selection and safe package transaction regression tests."""
import os
import pwd
import shutil
import sys
from pathlib import Path
import subprocess
import tempfile
import unittest
import test_airgap_image_identity as identity

CLI = Path(__file__).resolve().parents[1]


class TargetVersionTests(unittest.TestCase):
    run_shell = identity.AirgapIdentityTests.run_shell

    def test_point_release_normalization_and_invalid_targets(self):
        self.run_shell(r'''
[[ "$(airgap_normalize_ubuntu_release 26.04.1)" == 26.04 ]]
[[ "$(airgap_normalize_ubuntu_release 24.04.3)" == 24.04 ]]
[[ "$(airgap_normalize_ubuntu_release 26.04)" == 26.04 ]]
for value in 26.04.bad 26.10 22.04 ''; do
  if airgap_normalize_ubuntu_release "$value"; then exit 1; fi
done
''')

    def test_builder_default_is_destination_not_host_release(self):
        self.run_shell(r'''
make_repos
airgap_prompt_default() {
  case "$1" in
    target_release) [[ "$3" == 26.04 ]]; printf -v "$1" '%s' '26.04.1' ;;
    output_root) printf -v "$1" '%s' "$WORK/output" ;;
    *) return 1 ;;
  esac
}
airgap_build_bundle </dev/null
archive=("$WORK/output/"*.tar.gz)
[[ "${archive[0]}" == *ubuntu26.04-amd64* ]]
''')

    def test_bundle_platform_metadata_cannot_disagree(self):
        self.run_shell(r'''
make_repos
airgap_build_bundle </dev/null
mkdir "$WORK/extracted"
archive=("$WORK/output/"*.tar.gz)
root="$(airgap_extract_bundle_archive "${archive[0]}" "$WORK/extracted")"
printf 'UBUNTU_VERSION=24.04\nARCH=amd64\n' >"$root/apt/platform.env"
if airgap_validate_payload_archives "$root"; then exit 1; fi
''')

    def run_installer(self, installed, fail_simulation=False):
        # Exercise the actual APT resolver with a synthetic status DB and local
        # repository; the apply call is converted to a simulation. No host
        # package, sources, status or hook is modified.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            payload = root / 'payload'; payload.mkdir()
            (payload / 'requested-packages.txt').write_text('spark-version-fixture\n')
            package = root / 'pkg/DEBIAN'; package.mkdir(parents=True)
            package.chmod(0o755)
            control = 'Package: spark-version-fixture\nVersion: 1.28.3-2ubuntu1.11\nArchitecture: all\nMaintainer: Test <t@example.invalid>\nDescription: fixture\n'
            if fail_simulation:
                control += 'Depends: spark-fixture-unavailable-dependency\n'
            (package / 'control').write_text(control)
            deb = payload / 'fixture.deb'
            subprocess.run(['dpkg-deb', '--build', str(package.parent), str(deb)], check=True, capture_output=True)
            status = root / 'status'
            status.write_text('Package: spark-version-fixture\nStatus: install ok installed\nPriority: optional\nSection: misc\nArchitecture: all\nVersion: ' + installed + '\nDescription: fixture\n\n')
            parts = root / 'parts'; parts.mkdir()
            cfg = root / 'apt.conf'
            cfg.write_text(f'Dir::Etc::parts "{parts}";\nDir::Etc::main "/dev/null";\n')
            bin_dir = root / 'bin'; bin_dir.mkdir()
            real = shutil.which('apt-get')
            self.assertIsNotNone(real)
            wrapper = bin_dir / 'apt-get'
            wrapper.write_text(f'#!{sys.executable}\n' + """import os, sys, subprocess
args = sys.argv[1:]
with open(os.environ['CALLS'], 'a') as log:
    log.write(' '.join(args) + '\\n')
if 'install' in args and '--simulate' not in args:
    args = ['--simulate', *args]
opts = ['-o', 'Dir::State::status=' + os.environ['FIXTURE_STATUS'],
        '-o', 'Debug::NoLocking=1', '-o', 'APT::Sandbox::User=' + os.environ['FIXTURE_USER']]
raise SystemExit(subprocess.run([os.environ['REAL_APT'], *opts, *args]).returncode)
""")
            wrapper.chmod(0o755)
            log = root / 'calls'
            env = {**os.environ, 'LC_ALL': 'C', 'APT_CONFIG': str(cfg),
                   'PATH': str(bin_dir) + ':' + os.environ['PATH'],
                   'REAL_APT': real, 'FIXTURE_STATUS': str(status),
                   'FIXTURE_USER': pwd.getpwuid(os.getuid()).pw_name, 'CALLS': str(log)}
            result = subprocess.run(['bash', str(CLI / 'lib/airgap-packages.sh'), str(payload)], env=env, capture_output=True, text=True, timeout=30)
            return result, log.read_text().splitlines() if log.exists() else []

    def test_newer_installed_security_revision_is_preserved(self):
        result, calls = self.run_installer('1.28.3-2ubuntu1.12')
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertEqual(len(calls), 3)
        self.assertNotIn('Inst spark-version-fixture', result.stdout)
        self.assertIn('0 upgraded', result.stdout)

    def test_older_version_is_resolved_then_installed_without_removal(self):
        result, calls = self.run_installer('1.28.3-2ubuntu1.10')
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertEqual(len(calls), 3)
        self.assertIn(' update', calls[0])
        self.assertIn('--simulate', calls[1])
        self.assertNotIn('--simulate', calls[2])
        self.assertIn('Inst spark-version-fixture', result.stdout)
        for call in calls[1:]:
            self.assertIn('--no-remove', call)
            self.assertNotIn('--allow-downgrades', call)
            self.assertIn('Dir::Etc::sourcelist=', call)
            self.assertTrue(call.endswith('spark-version-fixture'))

    def test_dependency_conflict_does_not_run_install(self):
        result, calls = self.run_installer('1.24.0-2ubuntu7', fail_simulation=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(len(calls), 2)
        self.assertIn('--simulate', calls[1])

    def test_missing_requested_manifest_is_rejected_before_apt(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = subprocess.run(['bash', str(CLI / 'lib/airgap-packages.sh'), tmp], capture_output=True, text=True, timeout=10)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('requested-packages.txt is missing', result.stderr)


if __name__ == '__main__':
    unittest.main()
