#!/usr/bin/env bash

# PowerToy local server configuration.
#
# TCP/UDP port numbers range from 0 to 65535.
# On macOS, ports 0-1023 are privileged and normally require sudo.
# Choose a value from 1024-65535 for this local server, and avoid ports
# already used by another application.
DEFAULT_PORT=4173

# You can either edit DEFAULT_PORT above or run:
#   PORT=4174 ./scripts/start-local-server.sh
PORT="${PORT:-$DEFAULT_PORT}"

HOST="${HOST:-127.0.0.1}"

# Static file server runtime.
# "auto" tries python3 first, then macOS Ruby, then node if it is installed.
# You can also set this to "python3", "ruby", or "node".
SERVER_RUNTIME="${SERVER_RUNTIME:-auto}"

APP_NAME="PowerToy"
APP_SLUG="powertoy"
