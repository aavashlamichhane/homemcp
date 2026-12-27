# Production Deployment Guide

## 1. Scaffold Configuration & Environment (`homemcp init`)

Generate a clean `homemcp.config.yaml`, a `0600` `.env` with fresh 256-bit random keys, and a matching `agent.yaml`:

```bash
node packages/gateway/dist/cli.js init \
  --dir /opt/homemcp/gateway \
  --profile standard \
  --public-url https://homemcp.example.com
```

Profiles:

- `minimal`: `core`, `system`, `docker`, `auth`
- `standard`: adds `stacks`, `files`, `apps`, `alerts`, `backup`
- `full`: all 15 toolsets (optional modules start commented out until you add credentials)

Validate schema, `env:` references, file permissions, and security guardrails before starting:

```bash
node packages/gateway/dist/cli.js config validate \
  --config /opt/homemcp/gateway/config/homemcp.config.yaml \
  --env-file /opt/homemcp/gateway/.env \
  --strict
```

Alternatively, start manually from [examples/homemcp.config.example.yaml](../examples/homemcp.config.example.yaml), [examples/agent.yaml.example](../examples/agent.yaml.example), and [deploy/gateway/.env.example](../deploy/gateway/.env.example).

---

## 2. Host Agent (`homemcpd`, Linux `x86_64` & `arm64`)

1. Download the release tarball (`homemcpd-*-linux-noarch.tar.gz`) or build it locally with `bash deploy/agent/build-release.sh`.
2. Extract the built agent directory into `/opt/homemcp/agent/`.
3. Run the unified profile installer (auto-detects `x86_64` and `arm64`, creates the `homemcp` group and `homemcpd` service account, syncs `HOMEMCPD_HMAC_SECRET` from `--env-file`, installs `RuntimeDirectoryPreserve=yes`, and prints `HOMEMCP_GID`):
   ```bash
   sudo bash deploy/agent/install.sh \
     --profile read-only \
     --admin-user homelab \
     --stacks-root /srv/homelab/stacks \
     --media-root /srv/homelab/media \
     --agent-config /opt/homemcp/gateway/agent.yaml \
     --env-file /opt/homemcp/gateway/.env
   ```
4. Progressively widen host privileges only as needed (`--profile backup`, `--profile ops`, or `--profile full`).
5. Set `HOMEMCP_GID` in `/opt/homemcp/gateway/.env` to the GID printed by the installer (`getent group homemcp | cut -d: -f3`).
6. If enabling Restic backups (`--profile backup`), customize and install [deploy/agent/homemcp-backup.example.sh](../deploy/agent/homemcp-backup.example.sh) to `/usr/local/sbin/homemcp-backup` (`0750 root:root`).

---

## 3. Gateway Container Stack (`deploy/gateway/`)

1. Copy `deploy/gateway/docker-compose.yml` to `/opt/homemcp/gateway/docker-compose.yml`. By default it builds locally from the cloned repository (`HOMEMCP_IMAGE=homemcp-gateway:latest`) or pulls a prebuilt image when `HOMEMCP_IMAGE` points to a registry (such as `ghcr.io/<owner>/homemcp:latest`), and binds `127.0.0.1:${HOMEMCP_PORT:-8790}:8790` with `read_only: true`, `cap_drop: ALL`, and non-root uid `1000:1000`.
2. If you want to attach existing Docker networks (e.g., `cloudflared` or a reverse proxy), copy `deploy/gateway/docker-compose.override.example.yml` to `docker-compose.override.yml` (git-ignored) and uncomment the relevant blocks.
3. Launch with:
   ```bash
   bash deploy/gateway/deploy.sh          # builds locally by default (or pulls if HOMEMCP_IMAGE is a registry image)
   # or force pull / build:
   bash deploy/gateway/deploy.sh --pull
   bash deploy/gateway/deploy.sh --build
   ```
4. Route `https://homemcp.example.com` -> `http://127.0.0.1:8790` (or `http://homemcp:8790` over a shared Docker network) directly without response buffering for Streamable HTTP/SSE. Do **not** place a Cloudflare Access gate in front of `/oauth/*` or `/.well-known/*`; instead apply rate limiting to `/oauth/*` and `/account/*`.

---

## 4. Bootstrap Owner Passkey & Run Diagnostics

```bash
docker exec -it homemcp node /app/dist/cli.js auth bootstrap --config /config/homemcp.config.yaml
docker exec -it homemcp node /app/dist/cli.js doctor --config /config/homemcp.config.yaml
```

Open the printed single-use bootstrap URL in your browser to enroll your WebAuthn passkey, TOTP backup, and offline recovery codes.
