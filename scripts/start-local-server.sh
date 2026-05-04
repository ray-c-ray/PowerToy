#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# shellcheck source=/dev/null
source "$SCRIPT_DIR/local-server.config.sh"

SERVER_SCRIPT="$PROJECT_DIR/scripts/dev-server.mjs"
PID_FILE="$PROJECT_DIR/.${APP_SLUG}-server-${PORT}.pid"
LOG_FILE="$PROJECT_DIR/.${APP_SLUG}-server-${PORT}.log"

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

select_server_runtime() {
  case "$SERVER_RUNTIME" in
    auto)
      if server_executable="$(find_executable python3)"; then
        runtime="python3"
      elif server_executable="$(find_executable ruby)"; then
        runtime="ruby"
      elif server_executable="$(find_executable node)"; then
        runtime="node"
      else
        die "No supported local server runtime found. Install Python 3, or use the macOS Ruby runtime if available."
      fi
      ;;
    python3)
      server_executable="$(find_executable python3)" || die "python3 was not found."
      runtime="python3"
      ;;
    ruby)
      server_executable="$(find_executable ruby)" || die "ruby was not found."
      runtime="ruby"
      ;;
    node)
      server_executable="$(find_executable node)" || die "node was not found."
      runtime="node"
      ;;
    *)
      die "SERVER_RUNTIME must be auto, python3, ruby, or node."
      ;;
  esac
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

remove_stale_pid_file() {
  if [ -f "$PID_FILE" ]; then
    rm -f "$PID_FILE"
  fi
}

lsof_executable="$(find_executable lsof)" || die "lsof was not found."
validate_port
select_server_runtime

if [ ! -f "$SERVER_SCRIPT" ]; then
  die "Server script not found at $SERVER_SCRIPT."
fi

if [ -f "$PID_FILE" ]; then
  existing_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$existing_pid" ] && is_pid_running "$existing_pid"; then
    port_pids="$(listener_pids)"
    if is_powertoy_server_pid "$existing_pid" || pid_list_contains "$existing_pid" "$port_pids"; then
      printf '%s is already running at http://localhost:%s (PID %s).\n' "$APP_NAME" "$PORT" "$existing_pid"
      exit 0
    fi

    printf 'Removing stale PID file that points at unrelated PID %s.\n' "$existing_pid"
  fi

  remove_stale_pid_file
fi

port_pids="$(listener_pids)"
if [ -n "$port_pids" ]; then
  for pid in $port_pids; do
    if is_powertoy_server_pid "$pid"; then
      printf '%s is already running at http://localhost:%s (PID %s).\n' "$APP_NAME" "$PORT" "$pid"
      printf '%s\n' "$pid" > "$PID_FILE"
      exit 0
    fi
  done

  printf 'Port %s is already in use by another process:\n' "$PORT" >&2
  "$lsof_executable" -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null >&2 || true
  exit 1
fi

cd "$PROJECT_DIR"
printf '\n[%s] Starting %s on %s:%s with %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$APP_NAME" "$HOST" "$PORT" "$runtime" >> "$LOG_FILE"
case "$runtime" in
  python3)
    nohup "$server_executable" -m http.server "$PORT" --bind "$HOST" --directory "$PROJECT_DIR" >> "$LOG_FILE" 2>&1 &
    ;;
  ruby)
    nohup "$server_executable" -run -e httpd "$PROJECT_DIR" -p "$PORT" -b "$HOST" >> "$LOG_FILE" 2>&1 &
    ;;
  node)
    HOST="$HOST" PORT="$PORT" nohup "$server_executable" "$SERVER_SCRIPT" >> "$LOG_FILE" 2>&1 &
    ;;
esac
server_pid="$!"
printf '%s\n' "$server_pid" > "$PID_FILE"

attempts=0
while [ "$attempts" -lt 50 ]; do
  if ! is_pid_running "$server_pid"; then
    remove_stale_pid_file
    die "$APP_NAME server exited before it started listening. See $LOG_FILE."
  fi

  if [ -n "$(listener_pids)" ]; then
    printf '%s running at http://localhost:%s (PID %s).\n' "$APP_NAME" "$PORT" "$server_pid"
    printf 'Runtime: %s (%s)\n' "$runtime" "$server_executable"
    printf 'Log: %s\n' "$LOG_FILE"
    exit 0
  fi

  attempts=$((attempts + 1))
  sleep 0.1
done

printf '%s started as PID %s, but the port was not confirmed yet.\n' "$APP_NAME" "$server_pid"
printf 'Check http://localhost:%s or inspect %s.\n' "$PORT" "$LOG_FILE"
