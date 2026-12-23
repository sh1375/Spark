#!/usr/bin/env bash
# Run only on an isolated disposable Spark VM with the reviewed Manager installed.
set -euo pipefail
[[ ${SPARK_DISPOSABLE_TEST:-} == yes && $# == 3 && ! -e /var/lib/spark-scanner/state.json ]] || exit 77
for tool in docker ip spark python3; do command -v "$tool" >/dev/null || exit 77; done
[[ -z "$(ip -4 route show default)" && -z "$(ip -6 route show default)" ]] || exit 77
docker info >/dev/null 2>&1 || exit 77
check_release() {
  local version
  version=$(python3 - "$1" <<'PY'
import json,sys
from pathlib import Path
state=json.loads(Path('/var/lib/spark-scanner/state.json').read_text())
expected=json.loads((Path(sys.argv[1])/'manifest.json').read_text())
if state['current']!=expected['version'] or state['image']!=expected['image']:
    raise SystemExit(1)
print(state['current'])
PY
)
  [[ $(docker network inspect -f '{{.Internal}}' "sparkscan${version}_isolated") == true ]]
  spark --scanner health
}
spark --scanner install "$1"
check_release "$1"
spark --scanner update "$2"
check_release "$2"
spark --scanner database "$3"
check_release "$3"
if spark --scanner update "$1"; then exit 1; fi
check_release "$3"
spark --scanner rollback
check_release "$2"
