#!/usr/bin/env bash
# Install homemcpd (Phase 1 read-only host agent)
# Run with sudo after reviewing variables:
#   sudo ADMIN_USER=homelab STACKS_ROOT=/srv/homelab/stacks bash install-p1.sh
set -Eeuo pipefail

ADMIN_USER="${ADMIN_USER:-homelab}"
STACKS_ROOT="${STACKS_ROOT:-/srv/homelab/stacks}"
PROJECTS_ROOT="${PROJECTS_ROOT:-}"
NODE_VERSION="${NODE_VERSION:-v24.13.0}"

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
  x86_64|amd64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  *)
    echo "Unsupported CPU architecture: $ARCH_RAW (supported: x86_64, aarch64)" >&2
    exit 1
    ;;
esac

getent group homemcp >/dev/null || groupadd --system homemcp
id -u homemcpd >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin -g homemcp -G adm,systemd-journal homemcpd
if id -u "$ADMIN_USER" >/dev/null 2>&1; then
  usermod -aG homemcp "$ADMIN_USER"
fi

mkdir -p /opt/homemcp /etc/homemcp /var/lib/homemcp/backup
if [ ! -x /opt/homemcp/node/bin/node ]; then
  TARBALL="node-${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz"
  TMPD=$(mktemp -d)
  curl -fsSLO --output-dir "$TMPD" "https://nodejs.org/dist/${NODE_VERSION}/${TARBALL}"
  curl -fsSLO --output-dir "$TMPD" "https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt"
  (cd "$TMPD" && grep "${TARBALL}" SHASUMS256.txt | sha256sum -c -)
  tar -C /opt/homemcp -xJf "$TMPD/${TARBALL}"
  ln -sfn "/opt/homemcp/node-${NODE_VERSION}-linux-${NODE_ARCH}" /opt/homemcp/node
  rm -rf "$TMPD"
fi

if [ ! -f /etc/homemcp/agent-hmac.secret ]; then
  openssl rand -hex 32 > /etc/homemcp/agent-hmac.secret
  chown root:homemcp /etc/homemcp/agent-hmac.secret
  chmod 0640 /etc/homemcp/agent-hmac.secret
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
if [ ! -f /etc/homemcp/agent.yaml ]; then
  for candidate in "$SCRIPT_DIR/agent.yaml.example" "$SCRIPT_DIR/../../examples/agent.yaml.example"; do
    if [ -f "$candidate" ]; then
      install -m 0640 -o root -g homemcp "$candidate" /etc/homemcp/agent.yaml
      break
    fi
  done
fi

if command -v setfacl >/dev/null 2>&1; then
  if [ -d "/home/$ADMIN_USER" ]; then
    setfacl -m u:homemcpd:rx "/home/$ADMIN_USER" || true
  fi
  READ_ROOTS=()
  [ -d "$STACKS_ROOT" ] && READ_ROOTS+=("$STACKS_ROOT")
  [ -n "$PROJECTS_ROOT" ] && [ -d "$PROJECTS_ROOT" ] && READ_ROOTS+=("$PROJECTS_ROOT")
  if [ "${#READ_ROOTS[@]}" -gt 0 ]; then
    setfacl -R -m u:homemcpd:rX -d -m u:homemcpd:rX "${READ_ROOTS[@]}" || true
    find "${READ_ROOTS[@]}" -maxdepth 4 \( -name '.env*' ! -name '*.example' -o -name '*.key' -o -name '*.pem' \) -exec setfacl -b {} + -exec chmod 600 {} + 2>/dev/null || true
  fi
fi

install -m 0644 "$SCRIPT_DIR/homemcpd.service" /etc/systemd/system/homemcpd.service
systemctl daemon-reload
systemctl enable --now homemcpd.service
systemctl is-active homemcpd.service

echo "homemcpd active. Set HOMEMCP_GID=$(getent group homemcp | cut -d: -f3) in your gateway .env"
