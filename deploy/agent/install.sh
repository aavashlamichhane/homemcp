#!/usr/bin/env bash
# Unified profile-based installer for homemcpd (Linux x86_64 and arm64)
#
# Usage:
#   sudo bash deploy/agent/install.sh --profile read-only|backup|ops|full \
#     [--admin-user homelab] [--stacks-root /srv/homelab/stacks] \
#     [--media-root /srv/homelab/media] [--share-roots "/srv/homelab/shares"] \
#     [--agent-config /path/to/agent.yaml] [--env-file /path/to/gateway/.env]
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROFILE="read-only"
ADMIN_USER="${ADMIN_USER:-homelab}"
STACKS_ROOT="${STACKS_ROOT:-/srv/homelab/stacks}"
MEDIA_ROOT="${MEDIA_ROOT:-/srv/homelab/media}"
SHARE_ROOTS="${SHARE_ROOTS:-/srv/homelab/shares}"
AGENT_CONFIG=""
ENV_FILE=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --profile) PROFILE="${2:?Missing value for --profile}"; shift 2 ;;
    --admin-user) ADMIN_USER="${2:?Missing value for --admin-user}"; shift 2 ;;
    --stacks-root) STACKS_ROOT="${2:?Missing value for --stacks-root}"; shift 2 ;;
    --media-root) MEDIA_ROOT="${2:?Missing value for --media-root}"; shift 2 ;;
    --share-roots) SHARE_ROOTS="${2:?Missing value for --share-roots}"; shift 2 ;;
    --agent-config) AGENT_CONFIG="${2:?Missing value for --agent-config}"; shift 2 ;;
    --env-file) ENV_FILE="${2:?Missing value for --env-file}"; shift 2 ;;
    -h|--help)
      sed -n '2,10p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

case "$PROFILE" in
  read-only|backup|ops|full) ;;
  *)
    echo "Invalid --profile '$PROFILE' (expected: read-only | backup | ops | full)" >&2
    exit 1
    ;;
esac

if [ "$(id -u)" -ne 0 ]; then
  echo "Please run this installer as root (e.g. sudo bash $0 ...)." >&2
  exit 1
fi

if [ ! -f /opt/homemcp/agent/dist/index.js ]; then
  echo "Missing /opt/homemcp/agent/dist/index.js — copy the built agent release into /opt/homemcp/agent/ first." >&2
  exit 1
fi

mkdir -p /etc/homemcp

if [ -n "$AGENT_CONFIG" ]; then
  install -m 0640 -o root -g root "$AGENT_CONFIG" /etc/homemcp/agent.yaml
fi

if [ -n "$ENV_FILE" ]; then
  if [ ! -f "$ENV_FILE" ]; then
    echo "Missing --env-file: $ENV_FILE" >&2
    exit 1
  fi
  HMAC_LINE="$(grep -E '^HOMEMCPD_HMAC_SECRET=' "$ENV_FILE" | tail -n 1 || true)"
  HMAC_VAL="${HMAC_LINE#HOMEMCPD_HMAC_SECRET=}"
  HMAC_VAL="${HMAC_VAL%$'\r'}"
  HMAC_VAL="${HMAC_VAL#\"}"
  HMAC_VAL="${HMAC_VAL%\"}"
  HMAC_VAL="${HMAC_VAL#\'}"
  HMAC_VAL="${HMAC_VAL%\'}"
  if [ -z "$HMAC_VAL" ] || [[ "$HMAC_VAL" == replace-with-* ]]; then
    echo "HOMEMCPD_HMAC_SECRET in $ENV_FILE is missing or still a placeholder." >&2
    exit 1
  fi
  umask 0077
  printf '%s\n' "$HMAC_VAL" > /etc/homemcp/agent-hmac.secret
  chmod 0640 /etc/homemcp/agent-hmac.secret
  unset HMAC_LINE HMAC_VAL
fi

echo "==> Installing base read-only host agent (homemcpd)..."
ADMIN_USER="$ADMIN_USER" STACKS_ROOT="$STACKS_ROOT" bash "$SCRIPT_DIR/install-p1.sh"

for f in /etc/homemcp/agent.yaml /etc/homemcp/agent-hmac.secret; do
  if [ -f "$f" ]; then
    chown root:homemcp "$f"
    chmod 0640 "$f"
  fi
done

if [ -n "$ENV_FILE" ]; then
  systemctl restart homemcpd.service
  systemctl is-active homemcpd.service
fi

if [ "$PROFILE" = "backup" ] || [ "$PROFILE" = "ops" ] || [ "$PROFILE" = "full" ]; then
  echo "==> Enabling least-privilege backup sudo rules..."
  bash "$SCRIPT_DIR/install-p4.sh"
fi

if [ "$PROFILE" = "ops" ] || [ "$PROFILE" = "full" ]; then
  echo "==> Enabling container/service operations permissions..."
  bash "$SCRIPT_DIR/install-p5.sh"
fi

if [ "$PROFILE" = "full" ]; then
  echo "==> Enabling scoped write ACLs for stacks/media/shares..."
  ADMIN_USER="$ADMIN_USER" STACKS_ROOT="$STACKS_ROOT" MEDIA_ROOT="$MEDIA_ROOT" SHARE_ROOTS="$SHARE_ROOTS" \
    bash "$SCRIPT_DIR/install-p6.sh"
fi

GID_VAL="$(getent group homemcp | cut -d: -f3)"
echo ""
echo "homemcpd installation complete (profile: $PROFILE)."
echo "  Socket:     /run/homemcpd/homemcpd.sock"
echo "  Agent cfg:  /etc/homemcp/agent.yaml"
echo "  HMAC file:  /etc/homemcp/agent-hmac.secret (0640 root:homemcp)"
echo "  Group GID:  HOMEMCP_GID=$GID_VAL"
echo "Ensure HOMEMCP_GID=$GID_VAL is set in your gateway .env."
