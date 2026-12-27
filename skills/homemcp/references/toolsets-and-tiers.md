# homemcp Toolsets, Scoped Endpoints & Risk Tiers

## Scoped Endpoints (Recommended)

Instead of connecting every chat session to `/mcp` (all 141 tools), connect to focused endpoints so your agent uses fewer tokens and follows least privilege:

| Use Case                 | Recommended Endpoint                        | Included Capabilities                                                                  |
| ------------------------ | ------------------------------------------- | -------------------------------------------------------------------------------------- |
| Core host & Docker ops   | `/mcp/core,system,docker,alerts`            | Overview, CPU/RAM/disks, journald, containers, updates, alerts                         |
| Security & exposure      | `/mcp/core,system,network,vaultwarden,auth` | Firewall/SSH audit, NPM + Cloudflare Tunnel/DNS, Vaultwarden health, PAT/OAuth clients |
| Encrypted backups        | `/mcp/core,backup,vaultwarden`              | Restic RPO status, snapshots, runs, integrity checks, Vaultwarden staging restores     |
| Stack deployment & files | `/mcp/core,docker,stacks,files`             | Curated Compose templates, policy validation, allowlisted file ops & soft-trash        |
| Media & downloads        | `/mcp/core,media,downloads`                 | Jellyfin search/Identify/metadata, qBittorrent & Jackett, seed-safe media renames      |
| Music library            | `/mcp/core,music,naviload`                  | Navidrome search/playlists/rescan and NaviLoad track staging & review                  |

## Risk Tiers (`T0`–`T3`)

| Tier | Scope                       | Confirmation Requirement                                            | Examples                                                                                                                   |
| ---- | --------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `T0` | `homemcp:read`              | None (read-only)                                                    | `homemcp_overview`, `system_health`, `docker_logs`, `network_audit`, `backup_status`                                       |
| `T1` | `homemcp:operate`           | None (bounded async / safe action)                                  | `backup_run`, `backup_verify`, `vaultwarden_backup_test`, `music_scan`, `alerts_ack`                                       |
| `T2` | `homemcp:admin` / `operate` | Plan-first (`*_plan`) + human browser `/confirm/:id`                | `docker_update_service`, `stacks_apply`, `docker_prune_apply`, `files_write_apply`, `vaultwarden_backup_prune_apply`       |
| `T3` | `homemcp:admin`             | Plan-first + **fresh WebAuthn passkey (`<= 5m`)** at `/confirm/:id` | `expose_apply`, `unexpose_apply`, `backup_restore`, `vaultwarden_backup_restore_staging`, `stacks_remove`, `system_reboot` |
