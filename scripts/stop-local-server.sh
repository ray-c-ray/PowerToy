#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck source=/dev/null
source "$SCRIPT_DIR/local-server.config.sh"

SERVER_SCRIPT="$PROJECT_DIR/scripts/dev-server.mjs"
PID_FILE="$PROJECT_DIR/.${APP_SLUG}-server-${PORT}.pid"

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "$1 is required but was not found in PATH."
}

find_executable() {
  name="$1"

  if command -v "$name" >/dev/null 2>&1; then
    command -v "$name"
    return 0
  fi

  for path in "/usr/bin/$name" "/usr/sbin/$name" "/bin/$name" "/sbin/$name" "/opt/homebrew/bin/$name" "/usr/local/bin/$name"; do
    if [ -x "$path" ]; then
      printf '%s\n' "$path"
      return 0
    fi
  done

  return 1
}

validate_port() {
  case "$PORT" in
    ''|*[!0-9]*)
      die "PORT must be a whole number from 1024 to 65535."
      ;;
  esac

  if [ "$PORT" -lt 1024 ] || [ "$PORT" -gt 65535 ]; then
    die "PORT must be from 1024 to 65535 for this non-root local server."
  fi
}

is_pid_running() {
  kill -0 "$1" >/dev/null 2>&1
}

command_for_pid() {
  ps -p "$1" -o command= 2>/dev/null || true
}

is_powertoy_server_pid() {
  command="$(command_for_pid "$1")"
  printf '%s\n' "$command" | grep -F "$SERVER_SCRIPT" >/dev/null 2>&1 ||
    printf '%s\n' "$command" | grep -F "scripts/dev-server.mjs" >/dev/null 2>&1 ||
    {
      printf '%s\n' "$command" | grep -F "$PROJECT_DIR" >/dev/null 2>&1 &&
        {
          printf '%s\n' "$command" | grep -F "http.server" >/dev/null 2>&1 ||
            printf '%s\n' "$command" | grep -F "un -e httpd" >/dev/null 2>&1
        }
    }
}

listener_pids() {
  "$lsof_executable" -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | sort -u || true
}

pid_list_contains() {
  needle="$1"
  haystack="$2"

  for pid in $haystack; do
    if [ "$pid" = "$needle" ]; then
      return 0
    fi
  done

  return 1
}

stop_pid() {
  pid="$1"

  if ! is_pid_running "$pid"; then
    return 0
  fi

  printf 'Stopping %s server on port %s (PID %s)...\n' "$APP_NAME" "$PORT" "$pid"
  kill "$pid" 2>/dev/null || true

  attempts=0
  while [ "$attempts" -lt 50 ]; do
    if ! is_pid_running "$pid"; then
      return 0
    fi

    attempts=$((attempts + 1))
    sleep 0.1
  done

  printf 'PID %s did not exit after 5 seconds; forcing shutdown.\n' "$pid" >&2
  kill -KILL "$pid" 2>/dev/null || true
}

remove_pid_file() {
  if [ -f "$PID_FILE" ]; then
    rm -f "$PID_FILE"
  fi
}

lsof_executable="$(find_executable lsof)" || die "lsof was not found."
validate_port

stopped=0

if [ -f "$PID_FILE" ]; then
  pid_from_file="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$pid_from_file" ] && is_pid_running "$pid_from_file"; then
    port_pids="$(listener_pids)"
    if is_powertoy_server_pid "$pid_from_file" || pid_list_contains "$pid_from_file" "$port_pids"; then
      stop_pid "$pid_from_file"
      stopped=1
    else
      printf 'PID file points at unrelated PID %s; leaving that process alone.\n' "$pid_from_file" >&2
    fi
  fi

  remove_pid_file
fi

for pid in $(listener_pids); do
  if is_powertoy_server_pid "$pid"; then
    stop_pid "$pid"
    stopped=1
  else
    printf 'Port %s is in use by PID %s, but it does not look like %s. Leaving it alone.\n' "$PORT" "$pid" "$APP_NAME" >&2
  fi
done

if [ "$stopped" -eq 1 ]; then
  printf '%s server stopped.\n' "$APP_NAME"
else
  printf 'No %s server found on port %s.\n' "$APP_NAME" "$PORT"
fi
