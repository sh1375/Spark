#!/usr/bin/env python3
"""Synthetic local fixtures: no real .env, containers or network."""
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]
# Extract only the real helper functions, not the Manager entrypoint.
CORE=(ROOT/"lib/core.sh").read_text()
COMMON=CORE[CORE.index("env_get() {"):CORE.index("env_has_nonempty() {")]
BASH=r"""
set -e
fail() { printf '%s\n' "$*" >&2; }
warn() { printf '%s\n' "$*" >&2; }
env_validation_error() { printf '%s\n' "$*" >&2; return 1; }
""" + COMMON

class StudioUsernameTests(unittest.TestCase):
    def shell(self, script, *args, explicit=None):
        env=dict(os.environ)
        env.pop("SPARK_STUDIO_USERNAME",None)
        if explicit is not None: env["SPARK_STUDIO_USERNAME"]=explicit
        return subprocess.run(["bash","-c",BASH+"\n"+script,"fixture",*map(str,args)],
                              env=env,capture_output=True,text=True)

    def test_fresh_unique_names_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); src=root/"template"; a=root/"a"; b=root/"b"
            src.write_text("OTHER=fake-fixture\nDASHBOARD_USERNAME=supabase\nDASHBOARD_USERNAME=admin\n")
            for target in (a,b):
                self.assertEqual(self.shell('spark_create_fresh_supabase_env "$1" "$2"',src,target).returncode,0)
                data=target.read_text()
                self.assertRegex(data,r"(?m)^DASHBOARD_USERNAME=studio-[0-9a-f]{16}$")
                self.assertEqual(data.count("DASHBOARD_USERNAME="),1)
                self.assertEqual(target.stat().st_mode & 0o777,0o600)
            self.assertNotEqual(a.read_text(),b.read_text())
            previous=a.read_bytes()
            self.assertNotEqual(self.shell('spark_create_fresh_supabase_env "$1" "$2"',src,a,explicit="custom_owner").returncode,0)
            self.assertEqual(previous,a.read_bytes())

    def test_explicit_and_legacy_existing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); src=root/"template"; target=root/"target"
            src.write_text("DASHBOARD_USERNAME=supabase\n")
            for invalid in ("supabase","ADMIN","root","-flag","wrong:colon","line\nbreak"):
                self.assertNotEqual(self.shell('spark_create_fresh_supabase_env "$1" "$2"',src,target,explicit=invalid).returncode,0)
                self.assertFalse(target.exists())
            self.assertEqual(self.shell('spark_create_fresh_supabase_env "$1" "$2"',src,target,explicit="owner-studio").returncode,0)
            for name in ("owner-studio","supabase"):
                target.write_text("DASHBOARD_USERNAME="+name+"\n")
                before=target.read_bytes()
                result=self.shell('spark_validate_existing_dashboard_username "$1"',target)
                self.assertEqual(result.returncode,0)
                self.assertEqual(target.read_bytes(),before)
                if name=="supabase": self.assertIn("ASVS 6.3.2 pending",result.stderr)
            target.write_text("DASHBOARD_USERNAME=\n")
            self.assertNotEqual(self.shell('spark_validate_existing_dashboard_username "$1"',target).returncode,0)
            self.assertEqual(target.read_text(),"DASHBOARD_USERNAME=\n")

    def test_no_default_overwrite_or_fallback(self):
        for name in ("install-base","install-platform-c","airgap-runtime","runtime-fixes"):
            data=(ROOT/"lib"/(name+".sh")).read_text()
            self.assertIn('spark_create_fresh_supabase_env "${SUPABASE_ROOT}/.env.example" "${SUPABASE_ROOT}/.env"',data)
        for name in ("env-modern","admin","installation-universal","runtime-fixes-base","studio-session","installation-universal-base"):
            data=(ROOT/"lib"/(name+".sh")).read_text()
            self.assertNotIn('dashboard_user="${dashboard_user:-supabase}"',data)
            self.assertNotIn('env_set "$file" DASHBOARD_USERNAME "supabase"',data)
            self.assertNotIn('env_expect_exact "$file" DASHBOARD_USERNAME "supabase"',data)

    def test_python_generator(self):
        # unittest (or another test) can load stdlib secrets before this test.
        # Run the actual Spark package in a clean interpreter; never replace the
        # cached stdlib module or mutate the suite's import path.
        script = """
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from secrets import generator
assert Path(generator.__file__).resolve() == Path(sys.argv[1]) / "secrets/generator.py"
for _ in range(8):
    print(generator.generate_dashboard_username())
"""
        result = subprocess.run(
            [sys.executable, "-I", "-S", "-c", script, str(ROOT)],
            capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        usernames = result.stdout.splitlines()
        self.assertEqual(len(usernames), 8)
        self.assertEqual(len(set(usernames)), 8)
        self.assertTrue(all(re.fullmatch(r"studio-[0-9a-f]{16}", v) for v in usernames))

if __name__=="__main__":
    unittest.main()
