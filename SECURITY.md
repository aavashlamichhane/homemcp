# Security Policy

## Supported Versions

| Version          | Supported |
| ---------------- | --------- |
| `0.1.x` / `main` | Yes       |

## Trust Model Summary

`homemcp` is built for single-owner homelab administration exposed selectively over the internet:

- **No arbitrary command execution:** `homemcpd` exposes typed, Zod-validated verbs invoking explicit absolute binary paths with `shell: false`.
- **Mandatory redaction:** Every tool output, resource read, prompt response, job log, and outbound notification passes through `@homemcp/core` `Redactor`.
- **Untrusted external data fencing:** Logs, filenames, and service metadata are tagged as `untrusted_source` / `untrusted_data` so clients treat them as data rather than instructions.
- **Human-in-the-loop guarantees:** Tier 2/3 mutations enforce `PlanManager` SHA-256 payload digests and `ConfirmationGate` out-of-band confirmation; Tier 3 operations (`expose_apply`, `unexpose_apply`, `backup_restore`, `vaultwarden_backup_restore_staging`, `stacks_remove`, `system_reboot`) require fresh WebAuthn passkey verification (`auth_time <= 5m`).
- **Startup config guardrails:** Live `serve` mode refuses to boot with placeholder secrets (`replace-with-*`), short keys (`< 32` chars), `auth.mode: dev` on non-localhost URLs, or non-HTTPS remote `publicUrl` / `issuer`.

## Self-Hoster Hardening Checklist

1. Generate fresh 256-bit keys with `homemcp init` or `openssl rand -hex 32` and keep `.env` at mode `0600`.
2. Run `homemcp config validate --config ... --env-file ... --strict` before every deploy.
3. Start with `deploy/agent/install.sh --profile read-only` and only enable `backup`, `ops`, or `full` privileges when needed.
4. Keep `server.allowedHosts` set to your exact hostname(s) and rate-limit `/oauth/*` and `/account/*` at your edge/reverse proxy.
5. Connect AI clients to scoped endpoints (e.g. `/mcp/core,system,docker`) rather than exposing all toolsets to every chat session.

## Reporting Vulnerabilities

If you discover a security issue, **do not** open a public GitHub issue or post live credentials, hostnames, or exploit payloads publicly.

Please report vulnerabilities privately via the repository's **Security -> Advisories -> Report a vulnerability** page on GitHub (or contact the maintainer privately) with reproduction steps, impact assessment, and the affected commit or version.
