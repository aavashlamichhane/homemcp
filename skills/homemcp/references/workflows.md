# Built-In Operational Workflows (14 MCP Prompts)

`homemcp` ships 14 structured MCP workflow prompts you can invoke directly or follow manually:

1. **`daily_briefing`** — Concise morning overview: host health, open alerts, backup freshness, active downloads, and media sessions.
2. **`weekly_health_report`** — 7-day disk usage trends, journald error summaries, pending OS updates, backup integrity, exposure drift, and Jellyfin library issues.
3. **`incident_response`** _(arg: `symptom`)_ — Structured read-only outage triage across host metrics, systemd units, Docker containers, journald errors, and network/tunnel probes before proposing remediation.
4. **`triage_service`** _(arg: `service`)_ — Deep single-service inspection: container profile, mounts, routes, live stats, recent logs, and host pressure.
5. **`security_review`** — Read-only posture audit across UFW, `sshd`, wildcard listeners, failed SSH logins, Tailscale, public routes lacking Access policies, and Vaultwarden lockdown flags.
6. **`exposure_audit`** — Cross-checks Nginx Proxy Manager hosts, Cloudflare Tunnel ingress, and DNS CNAMEs to find orphaned routes or unprotected hostnames, then uses `unexpose_plan` (`T3` passkey) for safe cleanup.
7. **`safe_update_containers`** _(arg: `service?`)_ — Checks available digests, verifies backup freshness and protected containers, then applies `docker_update_service` (`T2`) with automatic health-check rollback.
8. **`pre_reboot_check`** — Verifies zero active backups/jobs, Jellyfin streams, or downloads and confirms pending kernel updates before proposing a `T3` passkey-gated `system_reboot`.
9. **`disk_cleanup`** — Audits filesystem growth (`days_until_full`), Docker reclaimable space (`docker_prune_plan`), and media/share directories, recommending soft-delete via `files_trash` only.
10. **`restore_drill`** _(arg: `set`)_ — Non-destructive backup verification (`backup_status`, `backup_snapshots`, `backup_restore_test` / `backup_verify`).
11. **`deploy_service`** _(args: `name`, `template`, `hostname?`, `access?`)_ — Plans deployment from hardened curated Compose templates (`T2`) and optional NPM + Cloudflare exposure (`T3` passkey).
12. **`media_maintenance`** _(arg: `query?`)_ — Scans Jellyfin metadata problems, searches/applies `jellyfin_identify_*`, and runs qBittorrent-safe renames (`media_rename_plan` → `apply`).
13. **`build_playlist`** _(args: `name`, `theme_or_songs`)_ — Matches tracks in Navidrome, searches YouTube candidates via NaviLoad, downloads user-approved picks, and guides human metadata tag review.
14. **`first_time_setup_audit`** — Post-deployment verification of enabled toolsets, host agent connectivity, security posture, backup freshness, and alert channels.
