"""Execute the offline install source check with synthetic bundle contents."""
from pathlib import Path
import subprocess
import tempfile
import unittest

LIBRARY = Path(__file__).resolve().parents[1] / "lib/airgap-edge-functions-runtime-fix.sh"


class FallbackImportMapTests(unittest.TestCase):
    def assert_map_result(self, payload_map, upstream_map=None, accepted=True):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            spark = root / "spark"
            upstream = root / "upstream"
            bundle = root / "bundle"
            router = root / "router.ts"
            router.write_text("// local router\n")
            (spark / "supabase/functions").mkdir(parents=True)
            (bundle / "edge-functions/main").mkdir(parents=True)
            (bundle / "edge-functions/main/index.ts").write_bytes(router.read_bytes())
            (bundle / "edge-functions/deno.jsonc").write_text(payload_map)
            if upstream_map is not None:
                source_map = upstream / "docker/volumes/functions/deno.jsonc"
                source_map.parent.mkdir(parents=True)
                source_map.write_text(upstream_map)
            result = subprocess.run(
                ["bash", "-c", '''
airgap_build_npm_payload() { :; }
airgap_validate_checksum_manifest() { :; }
airgap_validate_bundle_dir() { :; }
install_step_7() { :; }
install_step_10() { :; }
source "$1" || exit 99
SPARK_ROOT="$2" SUPABASE_SOURCE="$3" SPARK_EDGE_MAIN_ROUTER="$4"
_airgap_edge_verify_payload_against_restored_sources "$5"
''', "_", str(LIBRARY), str(spark), str(upstream), str(router), str(bundle)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(result.returncode, 0 if accepted else 1, result.stderr)

    def test_exact_fallback_is_accepted(self):
        self.assert_map_result('{"imports":{}}\n')

    def test_unexpected_fallback_is_rejected(self):
        self.assert_map_result('{"imports":{},"scopes":{}}\n', accepted=False)

    def test_pinned_upstream_map_is_accepted(self):
        source = '{"imports": {}, "scopes": {}}\n'
        self.assert_map_result(source, upstream_map=source)

    def test_upstream_map_mismatch_is_rejected(self):
        self.assert_map_result('{"imports":{}}\n', upstream_map='{"imports": {}}\n', accepted=False)


if __name__ == "__main__":
    unittest.main()
