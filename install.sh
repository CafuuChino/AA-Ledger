#!/bin/sh
# Run from an interactive terminal with Docker Engine and Compose v2 installed.
set -eu
cd "$(dirname "$0")"
umask 077
mode=${1:-install}
case "$mode" in
  install|--init|--check|--reset-token) ;;
  *) echo 'Usage: sh install.sh [--init|--check|--reset-token]' >&2; exit 2 ;;
esac
if [ ! -f .env ]; then
  cp .env.example .env
  echo 'Created .env. Edit BIND_IP, PORT and optional HTTPS settings before deployment.'
fi
if [ "$mode" = --init ]; then exit 0; fi
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
  compose() { docker compose --env-file .env "$@"; }
elif command -v docker-compose >/dev/null && docker-compose version --short | grep -Eq '^v?([2-9]|[1-9][0-9]+)\.'; then
  compose() { docker-compose --env-file .env "$@"; }
else
  echo 'Docker Compose v2 is required. Install Docker Engine and the Compose plugin first.' >&2
  exit 1
fi
# Let Compose parse the file. Never source a deployment configuration as shell code.
compose config --quiet
settings=$(compose config --environment)
setting() { printf '%s\n' "$settings" | sed -n "s/^$1=//p"; }
bind=$(setting BIND_IP)
port=$(setting PORT)
origin=$(setting PUBLIC_ORIGIN)
profiles=$(setting COMPOSE_PROFILES)
bind=${bind:-127.0.0.1}
port=${port:-8080}
case "$profiles" in
  ''|caddy) ;;
  *) echo 'COMPOSE_PROFILES must be empty or caddy.' >&2; exit 1 ;;
esac
case "$port" in ''|*[!0-9]*) echo 'Invalid PORT' >&2; exit 1 ;; esac
if [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then echo 'PORT must be 1 through 65535.' >&2; exit 1; fi
if [ -n "$origin" ]; then
  if ! printf '%s\n' "$origin" | grep -Eq '^https://[A-Za-z0-9.-]+(:[0-9]+)?$'; then
    echo 'Use an HTTPS origin without path or trailing slash.' >&2; exit 1
  fi
elif [ "$profiles" = caddy ] || [ "$bind" != 127.0.0.1 ]; then
  echo 'Set PUBLIC_ORIGIN for HTTPS, or use 127.0.0.1 without Caddy.' >&2; exit 1
fi
if [ "$profiles" = caddy ] && [ "$bind" != 127.0.0.1 ]; then
  echo 'Keep the backend on 127.0.0.1 when using Caddy. Use CADDY_BIND_IP for public access.' >&2; exit 1
fi
if [ "$mode" = --check ]; then echo 'Compose and configuration checks passed.'; exit 0; fi
if [ ! -t 1 ] || [ ! -t 0 ]; then echo 'Run setup in an interactive terminal.' >&2; exit 1; fi
docker info >/dev/null
if [ "$mode" = --reset-token ]; then
  printf 'Replace the owner Token and sign out all sessions? Type RESET: '
  read -r confirmation
  if [ "$confirmation" != RESET ]; then echo 'Canceled.'; exit 1; fi
  compose stop ledger
  compose run --rm --no-deps ledger node server/provision.ts --reset
else
  compose build ledger
  compose run --rm --no-deps ledger node server/provision.ts
fi
compose up -d --wait --wait-timeout 120
if [ -n "$origin" ]; then
  printf 'AA Ledger: %s\n' "$origin"
else
  printf 'AA Ledger (server loopback only): http://%s:%s\n' "$bind" "$port"
fi
