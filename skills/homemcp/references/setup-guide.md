# homemcp Setup & Client Onboarding Guide

`homemcp` runs on your own Linux server (never hosted by a third party). You can test it in 60 seconds in mock mode, or deploy it in production using Docker + the `homemcpd` host agent.

## Option 1: Try Locally in Mock Mode (Zero Risk)

```bash
git clone <homemcp-repo-url> homemcp
cd homemcp
pnpm install && pnpm build
node packages/gateway/dist/cli.js doctor --mock
node packages/gateway/dist/cli.js serve --transport stdio --mock
```

## Option 2: Production Linux Deployment

### 1. Scaffold Config & Secrets

Run the onboarding wizard (generates `homemcp.config.yaml`, a `0600` `.env` with fresh 256-bit secrets, and `agent.yaml`):

```bash
node packages/gateway/dist/cli.js init --dir /opt/homemcp/gateway --profile standard
```

Or validate your existing config before deploying:

```bash
node packages/gateway/dist/cli.js config validate \
  --config /opt/homemcp/gateway/config/homemcp.config.yaml \
  --env-file /opt/homemcp/gateway/.env \
  --strict
```

### 2. Install the Host Agent (`homemcpd`)

Download or build the agent bundle (`deploy/agent/build-release.sh`), extract it into `/opt/homemcp/agent/`, and run the unified profile installer (auto-detects `x86_64` and `arm64`):

```bash
sudo bash deploy/agent/install.sh \
  --profile read-only \
  --admin-user homelab \
  --stacks-root /srv/homelab/stacks \
  --agent-config /opt/homemcp/gateway/agent.yaml \
  --env-file /opt/homemcp/gateway/.env
```

Profiles:

- `read-only`: baseline monitoring, logs, SMART disks, systemd status, Compose policy scan
- `backup`: adds least-privilege `sudo` rules for `/usr/local/sbin/homemcp-backup`
- `ops`: adds Docker lifecycle/update verbs and allowlisted `systemctl` control
- `full`: adds scoped write ACLs for Compose stacks, media renames, and soft-trash file ops

Sync `/etc/homemcp/agent-hmac.secret` with `HOMEMCPD_HMAC_SECRET` in `/opt/homemcp/gateway/.env`, and set `HOMEMCP_GID` to the GID printed by the installer (`getent group homemcp | cut -d: -f3`).

### 3. Start the Hardened Gateway Stack

```bash
cp deploy/gateway/docker-compose.yml /opt/homemcp/gateway/
# Optional: attach existing reverse-proxy / Cloudflare Tunnel networks
cp deploy/gateway/docker-compose.override.example.yml /opt/homemcp/gateway/docker-compose.override.yml
cd /opt/homemcp/gateway
bash /path/to/homemcp/deploy/gateway/deploy.sh
```

### 4. Enroll Your Passkey & Verify

```bash
docker exec -it homemcp node /app/dist/cli.js auth bootstrap --config /config/homemcp.config.yaml
docker exec -it homemcp node /app/dist/cli.js doctor --config /config/homemcp.config.yaml
```

Open the single-use bootstrap URL in your browser to register your WebAuthn passkey, TOTP authenticator, and offline recovery codes.

### 5. Connect Your AI Client

Use one of the client config templates in `templates/` (`claude-code.json`, `claude-desktop.json`, `cursor.json`, `vscode-copilot.json`, or `antigravity.json`) and replace `https://homemcp.example.com` with your own HTTPS URL.
