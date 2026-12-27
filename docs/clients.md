# Client Setup & Agent Skill

Ready-to-adapt client configs live in [examples/clients/](../examples/clients/) and [skills/homemcp/templates/](../skills/homemcp/templates/).

## OAuth 2.1 Remote Endpoint (Recommended)

Point MCP clients supporting Streamable HTTP + OAuth 2.1 to:

- Full server: `https://homemcp.example.com/mcp`
- Focused toolsets (reduces LLM context overhead and enforces least privilege):
  - `https://homemcp.example.com/mcp/core,system,docker,alerts`
  - `https://homemcp.example.com/mcp/core,backup,vaultwarden`
  - `https://homemcp.example.com/mcp/core,stacks,network,files`
  - `https://homemcp.example.com/mcp/core,media,downloads`
  - `https://homemcp.example.com/mcp/core,music,naviload`

### Supported Client Templates

- **Claude Code:** [skills/homemcp/templates/claude-code.json](../skills/homemcp/templates/claude-code.json)
- **Cursor:** [skills/homemcp/templates/cursor.json](../skills/homemcp/templates/cursor.json)
- **VS Code / GitHub Copilot:** [skills/homemcp/templates/vscode-copilot.json](../skills/homemcp/templates/vscode-copilot.json)
- **Antigravity:** [skills/homemcp/templates/antigravity.json](../skills/homemcp/templates/antigravity.json)
- **Claude Desktop (local mock or stdio):** [skills/homemcp/templates/claude-desktop.json](../skills/homemcp/templates/claude-desktop.json)

## Install the First-Party Agent Skill (`SKILL.md`)

Pairing the MCP server with [`skills/homemcp/SKILL.md`](../skills/homemcp/SKILL.md) teaches your coding agent when to call read-only tools first, how to respect `T0`–`T3` confirmation flows, how to fence untrusted log output, and which MCP workflow prompts to run.

- Copy `skills/homemcp/` into `.claude/skills/homemcp/`, `.agents/skills/homemcp/`, or your client's skills folder.
- Or generate a distributable zip package with `pnpm skill:package` (`dist-release/homemcp-skill-v<version>.zip`).

## Local / Dev Stdio

Use stdio transport (`node packages/gateway/dist/cli.js serve --transport stdio --mock` or with `--config /path/to/homemcp.config.yaml --env-file /path/to/.env`).

## Headless / CI PATs

Create a scoped PAT (`auth_pat_create`) restricted by `scopes`, `toolsets`, and source `cidrs`, reveal once via `/account/pat-reveal/:id` (passkey-gated), and send as `Authorization: Bearer hmp_...`.
