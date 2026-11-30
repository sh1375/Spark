import pathlib
import re
import unittest

CLI = pathlib.Path(__file__).resolve().parents[1]
LIB = CLI / "lib"

class DenoContractTests(unittest.TestCase):
    def test_single_authoritative_cache_and_activation_implementation(self):
        for name in ("_airgap_edge_cache_dependencies", "_airgap_edge_seed_live_cache"):
            definitions = [p.name for p in LIB.glob("*.sh") if re.search(r"^" + name + r"\(\)\s*\{", p.read_text(), re.M)]
            self.assertEqual(definitions, ["airgap-edge-functions-runtime-fix.sh"])

    def test_no_incompatible_cache_flag_in_deployment_scripts(self):
        for path in CLI.rglob("*.sh"):
            for line in path.read_text().splitlines():
                if not line.lstrip().startswith("#") and "deno cache " in line:
                    self.assertNotIn("--cached-only", line, str(path))

    def test_offline_proof_and_prestart_integrity(self):
        source = (LIB / "airgap-edge-functions-runtime-fix.sh").read_text()
        self.assertIn("--network none", source)
        self.assertIn("rsync -rlcni --delete", source)
        self.assertIn("deno cache --config", source)

    def test_supplement_verifies_cache_before_start(self):
        source = (CLI / "apply-edge-functions-supplement.sh").read_text()
        self.assertIn("docker volume inspect", source)
        self.assertIn("rsync -rlcni --delete", source)
        self.assertNotIn('--entrypoint sh "$actual_image"', source)
        self.assertIn("EDGE_RUNTIME_IMAGE_ID", source)

    def test_cache_uses_the_prepared_immutable_builder_without_repull(self):
        source = (LIB / "airgap-edge-functions-runtime-fix.sh").read_text()
        cache = source.split("_airgap_edge_cache_dependencies() {", 1)[1].split("_airgap_edge_build_payload() {", 1)[0]
        self.assertNotIn("docker pull", cache)
        self.assertIn("--network none", cache)
        self.assertEqual(cache.count("docker run --rm --pull=never"), 3)
        self.assertIn('cache_dir" "$deno_image_id"', source)

if __name__ == "__main__":
    unittest.main()
