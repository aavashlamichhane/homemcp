# homemcp

A **security-first, authenticated MCP (Model Context Protocol) server** for inspecting and safely managing a Linux home server from Claude Code, Cursor, VS Code Copilot, Claude Desktop, ChatGPT, Antigravity, or custom agents.

Designed from the ground up around **least privilege, typed host verbs, plan-confirm mutations, WebAuthn step-up authentication, and centralized secret redaction** — never raw shell execution over MCP.

---

## Architecture

```mermaid
flowchart LR
  Client["MCP Client (Claude / Cursor / Copilot / CLI)"] -->|"OAuth 2.1 + PKCE / PAT (HTTPS)"| Gateway["homemcp Gateway (Unprivileged Container)"]
  Gateway -->|"HTTP / API"| Proxy["Docker Socket Proxy (Read-Only + Minimal)"]
  Gateway -->|"HMAC + Timestamp Unix Socket"| Agent["homemcpd Host Agent (Systemd Service)"]
  Agent -->|"Typed Verbs & Allowlisted Sudo"| Host["Linux Host / Restic / Systemd / Compose"]
  Gateway -->|"SQLite + Audit Log"| DB[("homemcp.sqlite")]
```

| Layer                        | Security Boundary                                                                                                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Gateway Container**        | Non-root uid `1000:1000`, `read_only` rootfs, `cap_drop: ALL`, `no-new-privileges`, `homemcp_internal` bridge                                                                             |
| **Host Agent (`homemcpd`)**  | Runs outside container over a `0660` Unix socket signed with HMAC-SHA256 + nonce replay protection (`30s` window); executes only typed Zod-validated verbs with `execa({ shell: false })` |
| **Access Tiers (`T0`–`T3`)** | Read-only (`T0`), safe async jobs (`T1`), plan-then-confirm mutations (`T2`), and critical actions requiring a **fresh WebAuthn passkey** within 5 minutes (`T3`)                         |
| **Redaction & Trust**        | Single centralized `Redactor` scans all outputs, logs, audit records, and errors; external logs/metadata are tagged as untrusted data                                                     |

---

## Capabilities Overview

**141 tools across 15 toolsets**, **9 MCP resources**, and **14 workflow prompts** ([full generated reference](docs/tools.md) · [detailed feature catalog](docs/features.md)):

| Toolset       | Tools | Tiers      | Summary                                                                                                                                                              |
| ------------- | ----- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core`        | 6     | T0, T1     | Unified server overview, capabilities, async job status/cancel, audit logs                                                                                           |
| `system`      | 13    | T0, T2, T3 | CPU/RAM/thermal/battery health, sysstat trends, SMART disks, journald logs, security audit, systemd control, passkey-gated reboot                                    |
| `docker`      | 12    | T0, T2     | Container inspection/logs/stats, update checks, **auto-rollback digest updates**, prune plans                                                                        |
| `stacks`      | 11    | T0–T3      | Scan & validate Compose YAML against security policy, deploy curated templates, soft-trash removal                                                                   |
| `network`     | 14    | T0, T2, T3 | NPM proxy hosts, Cloudflare Tunnel ingress, DNS CNAMEs, exposure drift audit, reversible `expose_plan`/`expose_apply` & `unexpose_plan`/`unexpose_apply` sagas       |
| `backup`      | 6     | T0, T1, T3 | Restic S3/R2 freshness vs RPO, snapshot listing, manual runs, `restic check`, T3 staging-only restores                                                               |
| `vaultwarden` | 8     | T0–T3      | Health & lockdown audit + **dedicated Vaultwarden backup status, snapshots, run, integrity test, prune plan/apply, & T3 staging restore**                            |
| `apps`        | 1     | T0         | Configurable HTTP/HTTPS health probes across self-hosted apps                                                                                                        |
| `music`       | 14    | T0, T1, T2 | Navidrome/Subsonic library search, stats, rescan, fuzzy track matcher, playlist CRUD                                                                                 |
| `naviload`    | 10    | T0, T1     | Search and download tracks/albums/batches via NaviLoad and sync Navidrome                                                                                            |
| `media`       | 17    | T0, T1, T2 | Jellyfin libraries, sessions, search, problem finder, **Identify search/apply**, item inspect/metadata edit, single-item refresh, and qBittorrent-safe media renames |
| `downloads`   | 7     | T0, T1, T2 | Jackett torrent search/ranking, qBittorrent search/sort/inspect, categories, magnet/URL/result enqueue, pause/resume/recheck, plan-first removal                     |
| `alerts`      | 6     | T0, T1, T2 | Built-in metric/health rule watcher, ack/snooze, threshold tuning, `ntfy` + offline SQLite queue                                                                     |
| `files`       | 10    | T0, T1, T2 | Root-allowlisted file browse/read/write/move, `.env`/key denylist, soft-delete `.trash` (no `rm -rf`)                                                                |
| `auth`        | 6     | T0, T2, T3 | OAuth client listing/revocation and **passkey-revealed Personal Access Tokens (PATs)**                                                                               |

---

## Quick Start (60 Seconds in Mock Mode)

Run everything locally against realistic stateful fixtures without touching any server:

```bash
pnpm install
pnpm build

# Verify unit/integration tests, 40-task deterministic evals, and secret/privacy scanner
pnpm test
pnpm eval
pnpm check:secrets

# Run diagnostics across all mock connectors
node packages/gateway/dist/cli.js doctor --mock

# Start gateway in mock stdio mode (for Claude Desktop / MCP Inspector)
node packages/gateway/dist/cli.js serve --transport stdio --mock
```

Or run over local HTTP with `/mcp` or focused toolsets (e.g. `/mcp/vaultwarden,backup`):

```bash
node packages/gateway/dist/cli.js serve --transport http --mock
```

---

## Production Onboarding & Deployment

1. **Scaffold Config & Secrets (`homemcp init`):**
   ```bash
   node packages/gateway/dist/cli.js init --dir /opt/homemcp/gateway --profile standard
   node packages/gateway/dist/cli.js config validate \
     --config /opt/homemcp/gateway/config/homemcp.config.yaml \
     --env-file /opt/homemcp/gateway/.env \
     --strict
   ```
   Generates `homemcp.config.yaml`, a `0600` `.env` with fresh 256-bit random keys, and a matching `agent.yaml`.
2. **Install Host Agent (`homemcpd`, Linux `x86_64` & `arm64`):**
   Build or download the agent release (`deploy/agent/build-release.sh`), extract to `/opt/homemcp/agent/`, and run the unified profile installer:
   ```bash
   sudo bash deploy/agent/install.sh --profile read-only --agent-config /opt/homemcp/gateway/agent.yaml
   ```
   Upgrade progressively (`--profile backup`, `--profile ops`, or `--profile full`) only when needed.
3. **Start Hardened Gateway Container (`deploy/gateway/`):**
   Copy `deploy/gateway/docker-compose.yml` (pulls your published multi-arch container image or builds locally via `docker-compose.override.example.yml`, binding `127.0.0.1:8790` out of the box) and run `deploy/gateway/deploy.sh`.
4. **Enroll Passkey & Verify:**
   ```bash
   docker exec -it homemcp node /app/dist/cli.js auth bootstrap --config /config/homemcp.config.yaml
   docker exec -it homemcp node /app/dist/cli.js doctor --config /config/homemcp.config.yaml
   ```

Full step-by-step instructions are in [docs/deployment.md](docs/deployment.md), [docs/auth.md](docs/auth.md), and [docs/clients.md](docs/clients.md).

---

## First-Party Agent Skill (`SKILL.md`)

This repository ships a ready-to-use Agent Skill in [`skills/homemcp/`](skills/homemcp/SKILL.md) compatible with Claude Code, Cursor, VS Code Copilot, Codex CLI, Antigravity, and skill marketplaces.

- **Install free from Agensi.io:** [Linux Home Server & Homelab Admin on Agensi.io](https://agensi.io/skills/linux-home-server-homelab-admin) (free listing — includes `SKILL.md`, 14 operational workflows, setup & scoped-endpoint guides, and client config assets).
- **Use directly from this repo:** copy `skills/homemcp/` into your agent's skills directory (e.g. `.claude/skills/homemcp/` or `.agents/skills/homemcp/`).
- **Build a verified distributable zip:** run `pnpm skill:package` to run the secret/privacy scanner and output `dist-release/homemcp-skill-v<version>.zip` + `.sha256`.

---

## Encrypted Backups & Vaultwarden Backup Management

Backups use **Restic** (client-side AES-256 encryption) stored in an S3-compatible bucket (such as Cloudflare R2), keeping all encryption keys and bucket secrets isolated in `0600 root:root` files outside the MCP gateway. A generic reference wrapper script ships at [`deploy/agent/homemcp-backup.example.sh`](deploy/agent/homemcp-backup.example.sh).

Read [docs/backups.md](docs/backups.md) and [docs/runbooks/restore-vaultwarden.md](docs/runbooks/restore-vaultwarden.md) for details.

---

## Repository Structure

| Path                                                   | Description                                                                                                                                                            |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/core`](packages/core/README.md)             | Shared types, error model (`HomemcpError`), tier/scope rules, centralized redactor, YAML config loader & security auditor, Compose policy validator, path confinement  |
| [`packages/connectors`](packages/connectors/README.md) | Typed HTTP/API clients for Docker, NPM, Cloudflare, Subsonic/Navidrome, NaviLoad, Jellyfin, qBittorrent, Jackett, Vaultwarden, `ntfy`, Healthchecks.io, and `homemcpd` |
| [`packages/agent`](packages/agent/README.md)           | Privileged Linux host daemon (`homemcpd`): HMAC socket server, binary allowlist runner, and strict Zod-validated host verbs                                            |
| [`packages/gateway`](packages/gateway/README.md)       | MCP server (`stdio` / HTTP), OAuth 2.1 + WebAuthn + PAT auth server, onboarding CLI (`init`, `config validate`, `doctor`), SQLite stores, and all 15 tool modules      |
| [`packages/mock`](packages/mock/README.md)             | Stateful in-memory fixtures, `MockExecutor`, and mock HTTP connectors for zero-risk local testing and CI evals                                                         |
| [`skills/homemcp`](skills/homemcp/SKILL.md)            | First-party Agent Skill (`SKILL.md`, setup references, and client config templates for Claude Code, Cursor, Copilot, Desktop, and Antigravity)                         |
| [`templates`](templates/README.md)                     | Curated Compose service templates (`actual-budget`, `homepage`, `it-tools`, `ntfy`, `searxng`, `shlink`, `uptime-kuma`)                                                |
| [`deploy`](deploy/README.md)                           | Systemd units, sudoers rules, unified `x86_64`/`arm64` host installer, example backup wrapper, and hardened gateway Dockerfile/Compose                                 |
| [`evals`](evals/README.md)                             | Deterministic 40-task functional, security, safety, and prompt-injection evaluation suite                                                                              |
| [`docs`](docs/architecture.md)                         | Architecture, threat model, auth, backup guide, feature catalog, client setup, runbooks, and auto-generated tool docs                                                  |

---

## Documentation Index

- [Architecture Overview](docs/architecture.md) · [Threat Model](docs/threat-model.md) · [Security Policy](SECURITY.md)
- [Authentication (OAuth 2.1, Passkeys, PATs)](docs/auth.md) · [Connecting MCP Clients](docs/clients.md) · [Agent Skill](skills/homemcp/SKILL.md)
- [Encrypted Backups & Vaultwarden Backups](docs/backups.md) · [Full Feature Catalog](docs/features.md) · [Auto-Generated Tool Reference](docs/tools.md)
- [Production Deployment](docs/deployment.md) · [Evaluations](docs/evals.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)
- **Operational Runbooks:** [Restore Vaultwarden](docs/runbooks/restore-vaultwarden.md) · [Rotate Tunnel Token](docs/runbooks/rotate-tunnel-token.md) · [Add Service](docs/runbooks/add-service.md) · [Disk Full](docs/runbooks/disk-full.md) · [Break-Glass Recovery](docs/runbooks/break-glass.md)

## License

[Apache-2.0](LICENSE) · See [NOTICE](NOTICE) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
