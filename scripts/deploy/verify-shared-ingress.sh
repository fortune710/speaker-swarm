#!/usr/bin/env bash
# Verifies Speaker Swarm through the shared public ingress (host HAProxy).
# Usage: SITE_ADDRESS=swarm.example.com scripts/deploy/verify-shared-ingress.sh
set -euo pipefail

readonly CONNECT_TIMEOUT_SECONDS=5
readonly REQUEST_TIMEOUT_SECONDS=15
readonly ATTEMPTS=12
readonly RETRY_SECONDS=10

host="${SITE_ADDRESS:?Set SITE_ADDRESS to the public hostname}"
[[ "$host" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || {
  echo "SITE_ADDRESS must be a bare hostname" >&2
  exit 1
}

status_of() {
  curl \
    --silent \
    --show-error \
    --connect-timeout "$CONNECT_TIMEOUT_SECONDS" \
    --max-time "$REQUEST_TIMEOUT_SECONDS" \
    --proto "$1" \
    --output /dev/null \
    --write-out '%{http_code}' \
    "$2"
}

# The first deploy may need a minute for Caddy to obtain its certificate through
# HAProxy's port-80 route, so retry before failing.
check_https() {
  local status="" attempt
  for attempt in $(seq 1 "$ATTEMPTS"); do
    status="$(status_of '=https' "https://${host}/healthz" || true)"
    [[ "$status" == 200 ]] && return 0
    echo "Attempt ${attempt}/${ATTEMPTS}: https://${host}/healthz returned '${status}'" >&2
    sleep "$RETRY_SECONDS"
  done
  echo "Expected HTTPS ingress at ${host} to return 200 for /healthz, received '${status}'" >&2
  return 1
}

check_http_redirect() {
  local status
  status="$(status_of '=http' "http://${host}/")"
  case "$status" in
    301 | 302 | 307 | 308) ;;
    *)
      echo "Expected HTTP redirect from ${host}, received status ${status}" >&2
      return 1
      ;;
  esac
}

echo "Checking HTTPS routing for ${host}"
check_https

echo "Checking HTTP-to-HTTPS routing for ${host}"
check_http_redirect
