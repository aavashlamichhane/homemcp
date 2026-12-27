#!/usr/bin/env bash
set -Eeuo pipefail
cd "$(dirname "$0")"

if [ ! -f .env ]; then
  echo "Missing .env (run 'homemcp init' or copy from .env.example and chmod 600 .env)" >&2
  exit 1
fi

if [ ! -f ./config/homemcp.config.yaml ]; then
  echo "Missing ./config/homemcp.config.yaml (run 'homemcp init' or copy from examples/homemcp.config.example.yaml)" >&2
  exit 1
fi

chmod 600 .env

if grep -Eq '^(HOMEMCP_SECRET_KEY|HOMEMCPD_HMAC_SECRET)=(replace-with-|changeme|$)' .env; then
  echo "Refusing to deploy: HOMEMCP_SECRET_KEY or HOMEMCPD_HMAC_SECRET in .env still uses a placeholder or is empty." >&2
  exit 1
fi

mkdir -p ./data
docker compose config --quiet

CONFIGURED_IMAGE="$(grep -E '^HOMEMCP_IMAGE=' .env | tail -n 1 | cut -d= -f2- | tr -d "\"'\r" || true)"

if [ "${1:-}" = "--pull" ]; then
  docker compose pull
elif [ "${1:-}" = "--build" ] || [[ "$CONFIGURED_IMAGE" != */* ]]; then
  docker compose build
else
  docker compose pull --ignore-buildable || docker compose build
fi

docker compose up -d --remove-orphans
docker compose ps
