"""Database image protection with synthetic, local command fixtures only."""
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIB = ROOT / "lib" / "database.sh"
REVIEWED = "spark-postgres:17.6.1.136-sec20261226"
REVIEWED_ID = "sha256:58c19618dfae8e44ef3629e0352c1cf62a42e00aa6eb778bc9d58807fd75511"
OFFICIAL = "supabase/postgres:17.6.1.136"

SCRIPT = r"""
set -Eeuo pipefail
SPARK_ROOT="$1"
SUPABASE_ROOT="$1"
SUPABASE_SOURCE="$1"
fail() { printf '%s\n' "$*" >&2; }
source "$2"
docker() {
    case "$*" in
        'compose config --format json')
            printf '{"services":{"db":{"image":"%s"},"rest":{"image":"fixture-rest"}}}\n' "$DB_REF" ;;
        'compose config --services')
            printf 'db\nrest\nfunctions\navatar-worker\n' ;;
        'image inspect --format {{.Id}} '*)
            [[ "$IMAGE_ID" != missing ]] || return 1
            printf '%s\n' "$IMAGE_ID" ;;
        compose\ pull*|compose\ up*)
            printf '%s\n' "$*" >>"$SPARK_ROOT/commands" ;;
        *) printf 'unexpected docker invocation\n' >&2; return 1 ;;
    esac
}
git() {
    [[ "$OFFICIAL_REF" != missing ]] || return 1
    printf 'services:\n  db:\n    image: %s\n' "$OFFICIAL_REF"
}
case "$3" in
    update) spark_database_require_automatic_update_safe "$RUNTIME_REF" ;;
    startup)
        mode="$(spark_postgres_pull_mode)"
        spark_pull_supabase_images "$mode"
        spark_recreate_spark_workers ;;
    *) exit 99 ;;
esac
"""


class PostgresImageGuardTests(unittest.TestCase):
    def shell(self, action, ref, image_id=REVIEWED_ID, official=OFFICIAL, stamp="self-hosted/v0.8.7"):
        with tempfile.TemporaryDirectory() as work:
            env = dict(os.environ, DB_REF=ref, IMAGE_ID=image_id,
                       OFFICIAL_REF=official, RUNTIME_REF=stamp)
            p = subprocess.run(["bash", "-c", SCRIPT, "fixture", work, str(LIB), action],
                               env=env, capture_output=True, text=True)
            log = Path(work) / "commands"
            return p, log.read_text().splitlines() if log.exists() else []

    def test_upstream_upgrade_rejects_custom_image_before_any_runtime_operation(self):
        for ref in (REVIEWED, REVIEWED_ID, "another/custom:1"):
            result, commands = self.shell("update", ref)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(commands, [])
        self.assertEqual(self.shell("update", OFFICIAL)[0].returncode, 0)
        self.assertNotEqual(self.shell("update", OFFICIAL, official="missing")[0].returncode, 0)
        self.assertNotEqual(self.shell("update", OFFICIAL, stamp="unknown")[0].returncode, 0)

    def test_reviewed_image_never_pulled_even_on_worker_recreation(self):
        for ref in (REVIEWED, REVIEWED_ID):
            result, commands = self.shell("startup", ref)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(commands, [
                "compose pull rest functions avatar-worker",
                "compose up -d --force-recreate --pull never functions avatar-worker",
            ])

    def test_unavailable_changed_or_unreviewed_local_image_fails_closed(self):
        for ref, image_id in ((REVIEWED, "missing"), (REVIEWED, "sha256:" + "0"*64),
                              ("spark-postgres:17.6.1.136-sec-unreviewed", REVIEWED_ID),
                              ("sha256:" + "0"*64, REVIEWED_ID)):
            result, commands = self.shell("startup", ref, image_id=image_id)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(commands, [])

    def test_official_install_and_worker_updates_keep_ordinary_behavior(self):
        result, commands = self.shell("startup", OFFICIAL)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(commands, ["compose pull", "compose up -d --force-recreate functions avatar-worker"])

    def test_protection_is_wired_before_destructive_runtime_update(self):
        source = LIB.read_text()
        update = source[source.index("spark_database_update_supabase() {"):]
        self.assertLess(update.index('spark_database_require_automatic_update_safe "$current_ref"'),
                        update.index('backup_dir="/var/backups/spark/supabase-runtime-update-'))
        self.assertLess(update.index('spark_database_require_automatic_update_safe "$current_ref"'),
                        update.index("Stop Supabase API/runtime services"))
        step = (LIB.parent / "install-platform-a.sh").read_text()
        step = step[step.index("install_step_10() {"):]
        self.assertLess(step.index("spark_postgres_pull_mode"), step.index("spark_pull_supabase_images"))
        self.assertIn('db_start_pull="--pull never"', step)
        self.assertIn("docker compose up -d $db_start_pull db", step)
        self.assertIn("docker compose up -d $db_start_pull", step)
        app = (LIB.parent / "update.sh").read_text()
        self.assertIn('spark_postgres_pull_mode >/dev/null || return 1', app)
        self.assertIn('run_logged "Recreate Functions + Avatar Worker" spark_recreate_spark_workers', app)


if __name__ == "__main__":
    unittest.main()
