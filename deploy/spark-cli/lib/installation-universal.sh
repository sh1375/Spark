#!/usr/bin/env bash
# Final installation contract wrapper.
# Keep the previous universal installation contract intact, then override only
# Supabase Studio exposure to use plain HTTP on TCP/8443.

source "$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)/installation-universal-base.sh"

spark_universal_studio_host() {
  printf '%s\n' "${TURN_PUBLIC_IP:-${AIRGAP_SERVER_IP:-${API_DOMAIN:-127.0.0.1}}}"
}

write_supabase_studio_gateway() {
  cat >/etc/nginx/sites-available/spark-supabase-admin <<'EOF_NGINX'
server {
    charset utf-8;
    charset_types text/plain text/css text/xml application/xml application/rss+xml application/javascript application/manifest+json image/svg+xml;
    listen 8443 default_server;
    server_name _;
    server_tokens off;
    client_max_body_size 50m;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $spark_connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 3600s;
    }
}
EOF_NGINX
}

studio_external_is_open() {
  [[ -L /etc/nginx/sites-enabled/spark-supabase-admin ]] || return 1
  ss -lnt 2>/dev/null | grep -Eq '(^|[[:space:]])(0\.0\.0\.0|\*|\[::\]):8443[[:space:]]'
}

spark_universal_studio_health() {
  local dashboard_user dashboard_password
  dashboard_user="$(env_get "${SUPABASE_ROOT}/.env" DASHBOARD_USERNAME)"
  dashboard_password="$(env_get "${SUPABASE_ROOT}/.env" DASHBOARD_PASSWORD)"
  spark_dashboard_username_valid "$dashboard_user" || { fail "DASHBOARD_USERNAME missing or invalid; explicit Studio repair required."; return 1; }
  [[ -n "$dashboard_password" ]] || return 1
  curl --noproxy '*' -fsSL --connect-timeout 5 --max-time 15 \
    -u "${dashboard_user}:${dashboard_password}" \
    http://127.0.0.1:8443/ -o /dev/null
}

spark_universal_studio_gateway_health() {
  local dashboard_user dashboard_password
  dashboard_user="$(env_get "${SUPABASE_ROOT}/.env" DASHBOARD_USERNAME)"
  dashboard_password="$(env_get "${SUPABASE_ROOT}/.env" DASHBOARD_PASSWORD)"
  spark_dashboard_username_valid "$dashboard_user" || { fail "DASHBOARD_USERNAME missing or invalid; explicit Studio repair required."; return 1; }
  [[ -n "$dashboard_password" ]] || return 1
  curl --noproxy '*' -fsSL --connect-timeout 5 --max-time 15 \
    -u "${dashboard_user}:${dashboard_password}" \
    http://127.0.0.1:8000/ -o /dev/null
}

spark_universal_enable_studio() {
  require_file "${SUPABASE_ROOT}/.env" || return 1
  require_file "${SUPABASE_ROOT}/docker-compose.yml" || return 1
  [[ "$(docker inspect -f '{{.State.Running}}' supabase-studio 2>/dev/null || true)" == "true" ]] || {
    fail "supabase-studio container is not running."
    return 1
  }
  [[ "$(docker inspect -f '{{.State.Running}}' supabase-envoy 2>/dev/null || true)" == "true" ]] || {
    fail "supabase-envoy container is not running."
    return 1
  }
  [[ -e /etc/nginx/sites-enabled/spark ]] || {
    fail "Production Nginx is not active."
    return 1
  }
  if ! spark_universal_studio_gateway_health; then
    fail "Supabase Studio is not reachable through the local Envoy gateway on 127.0.0.1:8000."
    return 1
  fi
  if studio_external_is_open && spark_universal_studio_health; then
    return 0
  fi
  firewall_optional_allow_port 8443 || return 1
  write_supabase_studio_gateway || return 1
  ln -sfn /etc/nginx/sites-available/spark-supabase-admin /etc/nginx/sites-enabled/spark-supabase-admin
  if ! nginx -t >>"$CURRENT_LOG" 2>&1 || ! systemctl reload nginx >>"$CURRENT_LOG" 2>&1; then
    rm -f /etc/nginx/sites-enabled/spark-supabase-admin
    firewall_optional_close_port 8443
    fail "Supabase Studio Nginx listener on TCP/8443 could not be activated."
    return 1
  fi
  if ! spark_universal_studio_health; then
    rm -f /etc/nginx/sites-enabled/spark-supabase-admin
    rm -f /etc/nginx/sites-available/spark-supabase-admin
    firewall_optional_close_port 8443
    nginx -t >>"$CURRENT_LOG" 2>&1 && systemctl reload nginx >>"$CURRENT_LOG" 2>&1 || true
    fail "Supabase Studio did not pass the authenticated HTTP/8443 health probe."
    return 1
  fi
}

show_studio_connection_info() {
  local dashboard_user dashboard_password state host
  require_file "${SUPABASE_ROOT}/.env" || return 1
  dashboard_user="$(env_get "${SUPABASE_ROOT}/.env" DASHBOARD_USERNAME)"
  dashboard_password="$(env_get "${SUPABASE_ROOT}/.env" DASHBOARD_PASSWORD)"
  spark_dashboard_username_valid "$dashboard_user" || { fail "DASHBOARD_USERNAME missing or invalid; explicit Studio repair required."; return 1; }
  [[ -n "$dashboard_password" ]] || { fail "DASHBOARD_PASSWORD not found."; return 1; }
  host="$(spark_universal_studio_host)"
  state="CLOSED"; studio_external_is_open && state="OPEN"
  printf '\n%s%sSupabase Studio access%s\n' "$C_BOLD" "$C_CYAN" "$C_RESET"
  printf '%s\n' '────────────────────────────────────────────────────────────'
  printf 'State    : %s\n' "$state"
  printf 'URL      : http://%s:8443\n' "$host"
  printf 'Username : %s\n' "$dashboard_user"
  printf 'Password : %s\n' "$dashboard_password"
  printf '%s\n' '────────────────────────────────────────────────────────────'
}

open_supabase_studio_access() {
  local mode="${1:-interactive}" host
  host="$(spark_universal_studio_host)"
  if [[ "$mode" != "auto" ]]; then
    if ! confirm_word "Supabase Studio on http://${host}:8443 opens." "OPEN"; then
      warn "canceled."
      return 1
    fi
  fi
  spark_universal_enable_studio || {
    fail "Supabase Studio listener could not be enabled."
    return 1
  }
  ok "Supabase Studio is running and reachable on HTTP/8443."
  [[ "$mode" == "auto" ]] || show_studio_connection_info
}

close_supabase_studio_access() {
  rm -f /etc/nginx/sites-enabled/spark-supabase-admin
  rm -f /etc/nginx/sites-available/spark-supabase-admin
  firewall_optional_close_port 8443
  if ! nginx -t >>"$CURRENT_LOG" 2>&1 || ! systemctl reload nginx >>"$CURRENT_LOG" 2>&1; then
    fail "Supabase Studio TCP/8443 listener could not be disabled cleanly."
    return 1
  fi
  if ss -lnt 2>/dev/null | grep -Eq '(^|[[:space:]])(0\.0\.0\.0|\*|\[::\]):8443[[:space:]]'; then
    fail "TCP/8443 is still listening after disabling Supabase Studio."
    return 1
  fi
  ok "Supabase Studio HTTP/8443 access is disabled. Supabase API routes remain active."
}

install_step_12() {
  title
  new_log "install-12-host-agnostic-nginx"
  spark_apply_nginx_gzip_profile || return 1
  spark_universal_write_nginx || return 1
  run_logged "Nginx syntax" nginx -t || return 1
  run_logged "Reload Nginx" systemctl reload nginx || return 1
  run_logged "Validate wildcard-host frontend" spark_universal_test_nginx || { unmark_step 12; return 1; }
  if ! open_supabase_studio_access auto; then
    unmark_step 12
    return 1
  fi
  mark_step 12
}
