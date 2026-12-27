# Changelog

All notable changes to `homemcp` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Interactive and non-interactive onboarding wizard (`homemcp init`) generating `homemcp.config.yaml`, `0600` `.env` with fresh 256-bit random secrets, and matching `agent.yaml`.
- Configuration & security validator (`homemcp config validate --config ... --env-file ... --strict`) plus live startup security guardrails rejecting placeholder/weak secrets and non-HTTPS public URLs.
- Expanded `homemcp doctor` diagnostics covering all configured connectors, config security checks, `.env` permission checks, app health probes, and owner passkey bootstrap status.
- Unified Linux `x86_64` and `arm64` host agent installer (`deploy/agent/install.sh`) with progressive profiles (`read-only`, `backup`, `ops`, `full`), `examples/agent.yaml.example`, and generic `deploy/agent/homemcp-backup.example.sh`.
- Standalone `deploy/gateway/docker-compose.yml` using prebuilt GHCR images plus `docker-compose.override.example.yml` for local builds and external proxy/tunnel networks.
- 6 new MCP workflow prompts (`safe_update_containers`, `incident_response`, `exposure_audit`, `pre_reboot_check`, `media_maintenance`, `first_time_setup_audit`), bringing the total to 14.
- First-party Agent Skill package (`skills/homemcp/SKILL.md`, references, client config templates) and `pnpm skill:package` zip builder with integrated secret/privacy verification.
- Open-source community health files (`NOTICE`, `CODE_OF_CONDUCT.md`, issue/PR templates, Dependabot, expanded `SECURITY.md`) and CI integration for `pnpm eval` and `pnpm check:secrets`.

### Changed

- Scrubbed remaining personal example references and hardened `scripts/check-secrets.ts` with privacy pattern scanning.

## [0.1.0] - 2026-12-25

### Added

- Initial public release of `homemcp`: 141 MCP tools across 15 toolsets, 9 MCP resources, 8 workflow prompts, `homemcpd` HMAC-authenticated host agent, OAuth 2.1 + WebAuthn passkeys + PAT auth, `T0`–`T3` risk tiers, centralized secret redaction, curated Compose templates, encrypted Restic & Vaultwarden backup management, mock mode, and 40-task evaluation suite.
