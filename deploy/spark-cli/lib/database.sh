#!/usr/bin/env bash
# Spark database-layer operations.
# This module intentionally owns schema/RPC migrations and does not update the
# frontend application or the Supabase Docker/runtime version.
#
# Canonical rule: every Spark operational SQL migration belongs under
# /opt/spark/supabase/migrations. No deploy/spark-cli repair SQL fallback exists.
SPARK_MIGRATIONS_DIR="${SPARK_ROOT}/supabase/migrations"

spark_database_pending_migrations() {
  local migrations_dir="$SPARK_MIGRATIONS_DIR"
  local applied_versions file base version

  # The repository may legitimately contain no migrations yet. Once a migration
  # is added, this canonical directory is the only supported source.
  [[ -d "$migrations_dir" ]] || return 0
  [[ -f "${SUPABASE_ROOT}/docker-compose.yml" ]] || {
    fail "Supabase compose file not found: ${SUPABASE_ROOT}/docker-compose.yml"
    return 1
  }

  if ! applied_versions="$(compose exec -T db psql -X -U postgres -d postgres -Atqc \
    "select version from supabase_migrations.schema_migrations where version ~ '^[0-9]{14}$' order by version" \
    2>>"${CURRENT_LOG}")"; then
    fail "Unable to read Supabase migration history."
    return 1
  fi
  applied_versions="${applied_versions//$'\r'/}"
  while IFS= read -r version; do
    [[ -z "$version" || "$version" =~ ^[0-9]{14}$ ]] || {
      fail "Invalid migration version returned by database: ${version}"
      return 1
    }
  done <<< "$applied_versions"

  while IFS= read -r file; do
    base="$(basename "$file")"
    version="${base%%_*}"
    [[ "$version" =~ ^[0-9]{14}$ ]] || continue
    # Restored histories can contain gaps or a later timestamp from another
    # environment. A maximum-version check silently skips such pending files.
    if ! grep -Fxq -- "$version" <<< "$applied_versions"; then
      printf '%s\n' "$file"
    fi
  done < <(find "$migrations_dir" -maxdepth 1 -type f -name '*.sql' -print | sort)
}

spark_database_apply_migration_file() {
  local file="$1" base version name file_dir canonical_dir
  file_dir="$(realpath -m "$(dirname "$file")")"
  canonical_dir="$(realpath -m "$SPARK_MIGRATIONS_DIR")"
  if [[ "$file_dir" != "$canonical_dir" ]]; then
    fail "Refusing SQL outside canonical migration directory: $file"
    return 1
  fi

  base="$(basename "$file")"
  version="${base%%_*}"
  name="${base#*_}"
  name="${name%.sql}"

  [[ "$version" =~ ^[0-9]{14}$ ]] || {
    fail "Invalid migration filename: ${base}"
    return 1
  }
  [[ "$name" =~ ^[A-Za-z0-9_]+$ ]] || {
    fail "Unsafe migration name: ${base}"
    return 1
  }

  # Spark migrations are expected to be transaction-safe. Refuse constructs
  # that cannot be safely wrapped with the migration-history write.
  if grep -Eiq '^[[:space:]]*(BEGIN|START[[:space:]]+TRANSACTION|COMMIT|ROLLBACK)[[:space:]]*;|CREATE[[:space:]]+(UNIQUE[[:space:]]+)?INDEX[[:space:]]+CONCURRENTLY|^[[:space:]]*VACUUM\b' "$file"; then
    fail "Migration ${base} contains transaction-sensitive SQL; refusing automatic apply."
    return 1
  fi

  {
    printf 'BEGIN;\n'
    cat "$file"
    printf '\nINSERT INTO supabase_migrations.schema_migrations(version, name) VALUES (%s, %s) ON CONFLICT (version) DO NOTHING;\n' \
      "'${version}'" "'${name}'"
    printf "NOTIFY pgrst, 'reload schema';\n"
    printf 'COMMIT;\n'
  } | compose exec -T db psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
      >>"${CURRENT_LOG}" 2>&1 || return 1
  if [[ "$version" == 20261224160000 || "$version" == 20261230112500 ]]; then
    spark_attachment_api_ready || return 1
  fi
}

# Read only the effective database image; never log Compose's rendered secrets.
spark_runtime_db_image() (
  set -o pipefail
  cd "$SUPABASE_ROOT" || return 1
  docker compose config --format json | python3 -c '
import json,sys
image=json.load(sys.stdin)["services"]["db"]["image"]
if not isinstance(image,str) or not image or "\n" in image:
    raise SystemExit("invalid database image")
print(image)
'
)

# Explicitly reviewed single-image identity (same-version security candidate,
# verified scan and restore). A similar-looking tag is not evidence of trust.
spark_postgres_pull_mode() {
  local image actual
  local reviewed_ref="spark-postgres:17.6.1.136-sec20261226"
  local reviewed_id="sha256:58c19618dfae8e44ef3629e0352c1cf62a42e00aa6eb778bc9d58807fd75511"
  image="$(spark_runtime_db_image)" || return 1
  case "$image" in
    "$reviewed_ref"|"$reviewed_id")
      actual="$(docker image inspect --format '{{.Id}}' "$image")" || {
        fail "Reviewed PostgreSQL image unavailable locally; restore the verified candidate before starting." >&2
        return 1
      }
      [[ "$actual" == "$reviewed_id" ]] || {
        fail "Reviewed PostgreSQL image ID differs; restore the verified local candidate before starting." >&2
        return 1
      }
      printf 'reviewed\n'
      ;;
    spark-postgres:*|sha256:*)
      fail "Locally customized PostgreSQL tag is not an explicitly reviewed image; automatic pull refused." >&2
      return 1
      ;;
    *) printf 'standard\n' ;;
  esac
}

# Upstream snapshot replacement is permitted only when the effective current
# database image still matches the currently stamped official release.
# A customized local DB needs a reviewed deployment compatible with the new
# upstream release; automatically replacing it could undo a security fix.
spark_database_require_automatic_update_safe() (
  set -o pipefail
  local runtime_ref="$1" before official
  [[ "$runtime_ref" =~ ^self-hosted/v[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
    fail "Runtime provenance is missing; automatic database runtime update refused."
    return 1
  }
  before="$(spark_runtime_db_image)" || return 1
  official="$(git -C "$SUPABASE_SOURCE" show "${runtime_ref}:docker/docker-compose.yml" | python3 -c '
import sys,yaml
image=yaml.safe_load(sys.stdin)["services"]["db"]["image"]
if not isinstance(image,str) or not image or "$" in image or "\n" in image:
    raise SystemExit("ambiguous upstream database image")
print(image)
')" || {
    fail "Cannot verify the stamped upstream database image; automatic runtime update refused."
    return 1
  }
  [[ "$before" == "$official" ]] || {
    fail "Database uses a customized image. Automatic Supabase runtime replacement refused; review the new release and deploy a verified compatible image explicitly."
    return 1
  }
)

# Pull all non-database services for the locally reviewed candidate. Compose
# starts the verified local DB with --pull never afterwards.
spark_pull_supabase_images() {
  local mode="$1" service
  local -a services=()
  if [[ "$mode" == standard ]]; then
    (cd "$SUPABASE_ROOT" && docker compose pull)
    return
  fi
  [[ "$mode" == reviewed ]] || return 1
  local names
  names="$(cd "$SUPABASE_ROOT" && docker compose config --services)" || return 1
  while IFS= read -r service; do
    [[ -n "$service" && "$service" != db ]] || continue
    [[ "$service" =~ ^[A-Za-z0-9_.-]+$ && "$service" != -* ]] || return 1
    services+=("$service")
  done <<< "$names"
  (( ${#services[@]} > 0 )) || return 1
  (cd "$SUPABASE_ROOT" && docker compose pull "${services[@]}")
}

# Application-only rollouts target workers but Compose may start their
# dependencies. A reviewed local DB must never trigger a registry pull.
spark_recreate_spark_workers() {
  local mode
  mode="$(spark_postgres_pull_mode)" || return 1
  if [[ "$mode" == reviewed ]]; then
    (cd "$SUPABASE_ROOT" && docker compose up -d --force-recreate --pull never functions avatar-worker)
  else
    (cd "$SUPABASE_ROOT" && docker compose up -d --force-recreate functions avatar-worker)
  fi
}

spark_database_update_supabase() {
  title
  new_log "supabase-runtime-update"

  require_dir "${SUPABASE_SOURCE}/.git" || return 1
  require_file "${SUPABASE_ROOT}/docker-compose.yml" || return 1
  require_file "${SUPABASE_ROOT}/.env" || return 1

  if [[ -n "$(git -C "$SUPABASE_SOURCE" status --porcelain)" ]]; then
    fail "Supabase source has uncommitted changes; runtime update stopped."
    git -C "$SUPABASE_SOURCE" status --short | tee -a "$CURRENT_LOG"
    return 1
  fi

  local current_ref latest_ref current_commit backup_dir old_source_commit
  current_ref="$(spark_supabase_runtime_ref 2>/dev/null || true)"
  old_source_commit="$(git -C "$SUPABASE_SOURCE" rev-parse HEAD)" || return 1

  run_logged "Fetch latest stable Supabase releases" \
    git -C "$SUPABASE_SOURCE" fetch origin --tags --prune || return 1

  latest_ref="$(spark_supabase_stable_ref_from_source)"
  [[ "$latest_ref" =~ ^self-hosted/v[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
    fail "Unable to resolve latest stable Supabase self-hosted release."
    return 1
  }

  info "Current Supabase runtime: ${current_ref:-unknown}"
  info "Latest stable release    : $latest_ref"

  if [[ "$current_ref" == "$latest_ref" ]]; then
    ok "Supabase runtime is already on the latest stable release."
    return 0
  fi

  spark_database_require_automatic_update_safe "$current_ref" || return 1
  spark_transport_require_reviewed_runtime_update || return 1

  backup_dir="/var/backups/spark/supabase-runtime-update-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$backup_dir"
  cp -a "${SUPABASE_ROOT}/.env" "$backup_dir/.env" || return 1
  cp -a "${SUPABASE_ROOT}/docker-compose.yml" "$backup_dir/docker-compose.yml" || return 1
  [[ -f "${SUPABASE_ROOT}/.supabase-version" ]] && cp -a "${SUPABASE_ROOT}/.supabase-version" "$backup_dir/.supabase-version" || true
  tar -C "$SUPABASE_ROOT" \
    --exclude='./volumes/db/data' \
    --exclude='./volumes/storage' \
    --exclude='./volumes/functions' \
    -czf "$backup_dir/runtime-config.tgz" . >>"$CURRENT_LOG" 2>&1 || {
      fail "Unable to create Supabase runtime configuration backup."
      return 1
    }

  run_logged "Checkout latest stable Supabase $latest_ref" \
    git -C "$SUPABASE_SOURCE" checkout --detach "$latest_ref" || return 1

  if ! run_logged "Validate latest Supabase Docker snapshot" \
    bash -c "cd '${SUPABASE_SOURCE}/docker' && docker compose --env-file .env.example -f docker-compose.yml config --quiet"; then
    git -C "$SUPABASE_SOURCE" checkout --detach "$old_source_commit" >/dev/null 2>&1 || true
    return 1
  fi

  current_commit="$(git -C "$SUPABASE_SOURCE" rev-parse HEAD)" || return 1

  # Stop API/runtime services while preserving the PostgreSQL container and data.
  run_logged "Stop Supabase API/runtime services" bash -c \
    "cd '$SUPABASE_ROOT' && docker compose stop functions api-gw auth rest realtime storage supavisor studio vector imgproxy 2>/dev/null || true"

  if ! run_logged "Install latest Supabase runtime snapshot" \
    cp -a "${SUPABASE_SOURCE}/docker/." "$SUPABASE_ROOT/"; then
    fail "Runtime snapshot copy failed."
    return 1
  fi

  # Preserve Spark deployment secrets and persisted data.
  cp -a "$backup_dir/.env" "${SUPABASE_ROOT}/.env" || return 1
  chmod 600 "${SUPABASE_ROOT}/.env"

  cat >"${SUPABASE_ROOT}/.supabase-version" <<EOF_SUPABASE_VERSION
# Supabase self-hosted version stamp. Managed by Spark Manager.
ref=${latest_ref}
EOF_SUPABASE_VERSION

  SUPABASE_REF="$latest_ref"
  SUPABASE_COMMIT="$current_commit"
  save_config

  # Re-apply Spark-owned environment, functions and compose hardening over the
  # fresh official runtime snapshot. No Spark SQL migrations are executed here.
  install_step_6 || return 1
  install_step_7 || return 1
  install_step_8 || return 1
  install_step_9 || return 1
  install_step_10 || return 1

  run_logged "Reload PostgREST schema cache" \
    compose exec -T db psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
      -c "NOTIFY pgrst, 'reload schema';" || return 1

  run_logged "Validate upgraded Supabase runtime" supabase_core_ready || return 1
  spark_attachment_api_ready || return 1

  ok "Supabase runtime updated successfully."
  printf 'Previous runtime: %s\n' "${current_ref:-unknown}"
  printf 'Current runtime : %s\n' "$latest_ref"
  printf 'Backup          : %s\n' "$backup_dir"
  printf 'Log             : %s\n' "$CURRENT_LOG"
}

# Probe the published signatures, not pg_proc. Null actors cannot claim jobs,
# change policy or read objects. Do not pass service credentials in argv.
spark_attachment_api_ready() {
  local quota_applied
  quota_applied="$(compose exec -T db psql -X -U postgres -d postgres -Atqc \
    "select exists(select 1 from supabase_migrations.schema_migrations where version='20261230112500')" \
    2>>"${CURRENT_LOG}")" || return 1
  quota_applied="${quota_applied//$'\r'/}"
  [[ "$quota_applied" == t || "$quota_applied" == f ]] || return 1
  env_get "${SUPABASE_ROOT}/.env" SERVICE_ROLE_KEY | python3 -c '
import json, sys, time, urllib.request, urllib.error
key = sys.stdin.read().strip()
if not key:
    sys.exit("Attachment readiness requires the local API service credential")
class LocalOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None
client = urllib.request.build_opener(urllib.request.ProxyHandler({}), LocalOnly())
probes = {
    "spark_attachment_config": (dict(a=None, changes=None, reason=None), "42501"),
    "spark_attachment_effective": (dict(a=None, d=None, room=False), "42501"),
    "spark_attachment_claim": (dict(a=None, d=None, room=False, k="image", n=1, addr="127.0.0.1",
                   request_id=None, locked=False), "42501"),
    "spark_attachment_read": (dict(a=None, object_path=None), "P0002"),
}
if sys.argv[1] == "t":
    probes["spark_reserve_attachment_storage_v1"] = (dict(p_actor=None,p_bucket=None,p_path=None,p_bytes=None), False)
end = time.monotonic() + 30
for name, (payload, expected) in probes.items():
    req = urllib.request.Request("http://127.0.0.1:8000/rest/v1/rpc/" + name,
        json.dumps(payload).encode(), {"apikey":key,"Authorization":"Bearer "+key,"Content-Type":"application/json"})
    while True:
        try:
            with client.open(req, timeout=3) as response:
                if expected is False and json.loads(response.read(4096)) is False:
                    break
                sys.exit("Unexpected attachment probe success: " + name)
        except urllib.error.HTTPError as error:
            try:
                reply=json.loads(error.read(4096))
                if (expected is not False and error.code in ((403,) if expected == "42501" else (400, 500))
                    and reply.get("code") == expected and "permission denied" not in reply.get("message","").lower()):
                    break
            except (ValueError, AttributeError):
                pass
        except OSError:
            pass
        if time.monotonic() >= end:
            sys.exit("Attachment RPC not ready: " + name + ". Check applied attachment migrations and PostgREST cache.")
        time.sleep(1)
print("Attachment RPC signatures ready")
' "$quota_applied"
}

spark_attachment_reload() {
  compose exec -T db psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
    -c "NOTIFY pgrst, 'reload schema';" >/dev/null || return 1
  spark_attachment_api_ready
}
