#!/usr/bin/env node
import { access, constants, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import {
  auditConfigSecurity,
  auditEnvFilePermissions,
  loadConfig,
  parseDotEnv,
  Redactor,
} from '@homemcp/core';
import { startHttpGateway } from './auth/http-server.js';
import { OwnerAuthService } from './auth/webauthn.js';
import { runInitWizard, type InitProfile } from './cli/init.js';
import { buildMcpServer, createGatewayDeps } from './server/factory.js';

export type CliCommand =
  'serve' | 'doctor' | 'auth-bootstrap' | 'init' | 'config-validate' | 'help' | 'version';

export interface CliArgs {
  command: CliCommand;
  transport: 'stdio' | 'http';
  configPath?: string | undefined;
  envFile?: string | undefined;
  dbPath?: string | undefined;
  mock: boolean;
  force: boolean;
  strict: boolean;
  allowInsecure: boolean;
  nonInteractive: boolean;
  toolsets?: string | undefined;
  dir?: string | undefined;
  profile: InitProfile;
  publicUrl?: string | undefined;
  ownerName?: string | undefined;
  stacksRoot?: string | undefined;
  mediaRoot?: string | undefined;
  sharesRoot?: string | undefined;
  homemcpGid?: string | undefined;
}

export function parseCliArgs(argv: readonly string[]): CliArgs {
  let command: CliCommand = 'serve';
  let startIndex = 1;

  if (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    command = 'help';
  } else if (argv[0] === '--version' || argv[0] === '-v') {
    command = 'version';
  } else if (argv[0] === 'doctor') {
    command = 'doctor';
  } else if (argv[0] === 'init') {
    command = 'init';
  } else if (argv[0] === 'auth' && argv[1] === 'bootstrap') {
    command = 'auth-bootstrap';
    startIndex = 2;
  } else if (argv[0] === 'config' && argv[1] === 'validate') {
    command = 'config-validate';
    startIndex = 2;
  } else if (argv[0] === 'serve') {
    command = 'serve';
  } else {
    startIndex = 0;
  }

  let transport: 'stdio' | 'http' = 'stdio';
  let configPath: string | undefined;
  let envFile: string | undefined;
  let dbPath: string | undefined;
  let mock = false;
  let force = false;
  let strict = false;
  let allowInsecure = false;
  let nonInteractive = false;
  let toolsets: string | undefined;
  let dir: string | undefined;
  let profile: InitProfile = 'standard';
  let publicUrl: string | undefined;
  let ownerName: string | undefined;
  let stacksRoot: string | undefined;
  let mediaRoot: string | undefined;
  let sharesRoot: string | undefined;
  let homemcpGid: string | undefined;

  for (let i = startIndex; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      command = 'help';
    } else if (arg === '--transport' && argv[i + 1]) {
      transport = argv[++i] === 'http' ? 'http' : 'stdio';
    } else if (arg === '--config' && argv[i + 1]) {
      configPath = argv[++i];
    } else if (arg === '--env-file' && argv[i + 1]) {
      envFile = argv[++i];
    } else if (arg === '--db-path' && argv[i + 1]) {
      dbPath = argv[++i];
    } else if (arg === '--mock') {
      mock = true;
    } else if (arg === '--force') {
      force = true;
    } else if (arg === '--strict') {
      strict = true;
    } else if (arg === '--allow-insecure') {
      allowInsecure = true;
    } else if (arg === '--non-interactive') {
      nonInteractive = true;
    } else if (arg === '--toolsets' && argv[i + 1]) {
      toolsets = argv[++i];
    } else if (arg === '--dir' && argv[i + 1]) {
      dir = argv[++i];
    } else if (arg === '--profile' && argv[i + 1]) {
      const p = argv[++i];
      if (p === 'minimal' || p === 'standard' || p === 'full') {
        profile = p;
      }
    } else if (arg === '--public-url' && argv[i + 1]) {
      publicUrl = argv[++i];
    } else if (arg === '--owner' && argv[i + 1]) {
      ownerName = argv[++i];
    } else if (arg === '--stacks-root' && argv[i + 1]) {
      stacksRoot = argv[++i];
    } else if (arg === '--media-root' && argv[i + 1]) {
      mediaRoot = argv[++i];
    } else if (arg === '--shares-root' && argv[i + 1]) {
      sharesRoot = argv[++i];
    } else if (arg === '--gid' && argv[i + 1]) {
      homemcpGid = argv[++i];
    }
  }

  return {
    command,
    transport,
    configPath,
    envFile,
    dbPath,
    mock,
    force,
    strict,
    allowInsecure,
    nonInteractive,
    toolsets,
    dir,
    profile,
    publicUrl,
    ownerName,
    stacksRoot,
    mediaRoot,
    sharesRoot,
    homemcpGid,
  };
}

let activeRedactor = new Redactor();

async function buildEnvMap(envFile?: string): Promise<Record<string, string | undefined>> {
  if (!envFile) return process.env;
  const raw = await readFile(envFile, 'utf8');
  const parsed = parseDotEnv(raw);
  return { ...parsed, ...process.env };
}

function printHelp(): void {
  process.stdout.write(`homemcp — security-first authenticated MCP server for Linux home servers

Usage:
  homemcp serve [--transport stdio|http] [--config <path>] [--env-file <path>] [--toolsets <csv>] [--mock]
  homemcp init [--dir <path>] [--profile minimal|standard|full] [--public-url <url>] [--non-interactive] [--force]
  homemcp config validate --config <path> [--env-file <path>] [--strict]
  homemcp doctor [--config <path>] [--env-file <path>] [--mock]
  homemcp auth bootstrap --config <path> [--env-file <path>] [--force]

Options:
  --transport <stdio|http>   MCP transport mode (default: stdio)
  --config <path>            Path to homemcp.config.yaml
  --env-file <path>          Optional .env file to load for config validation / CLI runs
  --db-path <path>           Optional SQLite DB path (defaults to /data/homemcp.db in container)
  --toolsets <csv>           Restrict stdio server to specific toolsets
  --mock                     Run against realistic in-memory fixtures (no server required)
  --strict                   Treat config security warnings as errors in \`config validate\`
  --allow-insecure           Allow localhost HTTP URLs during local testing
  --non-interactive          Use flags/defaults without interactive prompts in \`init\`
  --force                    Allow overwriting existing files in \`init\` or re-bootstrapping auth
  -h, --help                 Show this help message
  -v, --version              Show version
`);
}

export async function runConfigValidate(args: CliArgs): Promise<number> {
  if (!args.configPath) {
    process.stderr.write('Missing required --config <path> flag.\n');
    return 1;
  }
  const redactor = new Redactor();
  activeRedactor = redactor;

  const envMap = await buildEnvMap(args.envFile);
  const config = await loadConfig(args.configPath, envMap, redactor);
  const issues = [
    ...(args.envFile ? await auditEnvFilePermissions(args.envFile) : []),
    ...auditConfigSecurity(config, { allowInsecureLocal: args.allowInsecure }),
  ];

  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  process.stdout.write(
    `Config schema OK: ${args.configPath} (toolsets: ${config.server.toolsets.join(', ')})\n`,
  );
  for (const issue of issues) {
    const tag = issue.severity === 'error' ? 'ERROR' : 'WARN ';
    process.stdout.write(`${tag} [${issue.code}] ${issue.path}: ${issue.message}\n`);
  }

  if (errors.length > 0 || (args.strict && warnings.length > 0)) {
    process.stderr.write(
      `Validation failed (${errors.length} error(s), ${warnings.length} warning(s)).\n`,
    );
    return 1;
  }
  process.stdout.write(
    `Security validation passed (${errors.length} error(s), ${warnings.length} warning(s)).\n`,
  );
  return 0;
}

export async function runInit(args: CliArgs): Promise<number> {
  const result = await runInitWizard({
    dir: args.dir ?? './homemcp-deploy',
    profile: args.profile,
    publicUrl: args.publicUrl ?? 'https://homemcp.example.com',
    ownerName: args.ownerName ?? 'Owner',
    stacksRoot: args.stacksRoot ?? '/srv/homelab/stacks',
    mediaRoot: args.mediaRoot ?? '/srv/homelab/media',
    sharesRoot: args.sharesRoot ?? '/srv/homelab/shares',
    homemcpGid: args.homemcpGid ?? '1000',
    force: args.force,
    nonInteractive: args.nonInteractive,
  });

  process.stdout.write(
    [
      `Initialized homemcp (${result.profile} profile, ${result.toolsets.length} toolsets):`,
      `  Config:       ${result.configPath}`,
      `  Env (0600):   ${result.envPath}  (fresh 256-bit keys generated; never printed)`,
      `  Agent config: ${result.agentConfigPath}`,
      `  Data dir:     ${result.dataDir}`,
      '',
      'Next steps:',
      `  1. Validate: homemcp config validate --config "${result.configPath}" --env-file "${result.envPath}"`,
      `  2. Install host agent: sudo bash deploy/agent/install.sh --profile read-only --agent-config "${result.agentConfigPath}" --env-file "${result.envPath}"`,
      '  3. Copy HOMEMCP_GID printed by the installer into your .env and start the gateway stack',
      '  4. Run `auth bootstrap` to enroll your WebAuthn passkey, TOTP, and recovery codes.',
    ].join('\n') + '\n',
  );
  return 0;
}

export async function runDoctor(args: CliArgs): Promise<number> {
  const redactor = new Redactor();
  activeRedactor = redactor;
  const envMap = await buildEnvMap(args.envFile);
  const config = args.configPath ? await loadConfig(args.configPath, envMap, redactor) : undefined;
  const isMock = args.mock || !config;
  let effectiveDbPath = args.dbPath;
  let hasPersistentDb = Boolean(args.dbPath);
  if (!isMock && !effectiveDbPath) {
    try {
      await access('/data', constants.W_OK);
      effectiveDbPath = '/data/homemcp.db';
      hasPersistentDb = true;
    } catch {
      effectiveDbPath = ':memory:';
      hasPersistentDb = false;
    }
  }
  const deps = createGatewayDeps({ config, dbPath: effectiveDbPath, mock: isMock, redactor });

  const checks: Array<{ name: string; ok: boolean; detail: string; warnOnly?: boolean }> = [];

  if (!isMock) {
    const secIssues = [
      ...(args.envFile ? await auditEnvFilePermissions(args.envFile) : []),
      ...auditConfigSecurity(deps.config, { allowInsecureLocal: args.allowInsecure }),
    ];
    const errors = secIssues.filter((i) => i.severity === 'error');
    const warnings = secIssues.filter((i) => i.severity === 'warning');
    checks.push({
      name: 'config-security',
      ok: errors.length === 0,
      detail:
        errors.length === 0
          ? `${warnings.length} warning(s)`
          : errors.map((e) => `${e.code} (${e.path})`).join('; '),
    });
  }

  try {
    const h = await deps.agent.healthz();
    checks.push({ name: 'agent', ok: h.ok, detail: `${h.verbs.length} verbs` });
  } catch (err) {
    checks.push({
      name: 'agent',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  if (deps.docker) {
    try {
      const c = await deps.docker.listContainers(false);
      checks.push({
        name: 'docker-socket-proxy',
        ok: true,
        detail: `${c.length} running containers`,
      });
    } catch (err) {
      checks.push({
        name: 'docker-socket-proxy',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deps.npm) {
    try {
      const h = await deps.npm.listProxyHosts();
      checks.push({ name: 'npm', ok: true, detail: `${h.length} proxy hosts` });
    } catch (err) {
      checks.push({
        name: 'npm',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deps.cloudflare) {
    try {
      const t = await deps.cloudflare.getTunnelStatus();
      checks.push({
        name: 'cloudflare',
        ok: true,
        detail: `${t.status} (${t.connections.length} conns)`,
      });
    } catch (err) {
      checks.push({
        name: 'cloudflare',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deps.vaultwarden) {
    try {
      const vw = await deps.vaultwarden.checkHealth({});
      checks.push({
        name: 'vaultwarden',
        ok: vw.alive,
        detail: vw.alive ? `alive (${vw.version ?? 'version unknown'})` : 'unreachable',
      });
    } catch (err) {
      checks.push({
        name: 'vaultwarden',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deps.subsonic) {
    try {
      const ok = await deps.subsonic.ping();
      checks.push({ name: 'navidrome', ok, detail: ok ? 'pong' : 'ping failed' });
    } catch (err) {
      checks.push({
        name: 'navidrome',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deps.naviload) {
    try {
      await deps.naviload.health();
      checks.push({ name: 'naviload', ok: true, detail: 'healthy' });
    } catch (err) {
      checks.push({
        name: 'naviload',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deps.jellyfin) {
    try {
      const jf = await deps.jellyfin.getHealth();
      checks.push({ name: 'jellyfin', ok: jf.ok, detail: `HTTP ${jf.status_code}` });
    } catch (err) {
      checks.push({
        name: 'jellyfin',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deps.qbittorrent) {
    try {
      const q = await deps.qbittorrent.getTransferInfo();
      checks.push({ name: 'qbittorrent', ok: true, detail: `status: ${q.connection_status}` });
    } catch (err) {
      checks.push({
        name: 'qbittorrent',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (deps.jackett) {
    try {
      const idx = await deps.jackett.listIndexers();
      checks.push({ name: 'jackett', ok: true, detail: `${idx.length} configured indexers` });
    } catch (err) {
      checks.push({
        name: 'jackett',
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const appChecks = deps.config.modules.apps?.checks ?? [];
  if (appChecks.length > 0) {
    let healthyApps = 0;
    for (const app of appChecks) {
      const res = await deps.httpProbe.probe(app.url, { timeoutMs: 5_000 });
      if (res.ok) healthyApps++;
    }
    checks.push({
      name: 'apps',
      ok: healthyApps === appChecks.length,
      detail: `${healthyApps}/${appChecks.length} probes healthy`,
      warnOnly: true,
    });
  }

  const rpId = new URL(deps.config.server.publicUrl).hostname;
  const authService = new OwnerAuthService(deps.db, {
    rpId,
    rpName: 'homemcp',
    origin: deps.config.server.publicUrl,
    secretKey: deps.config.auth.secretKey,
    ownerName: deps.config.auth.owner.name,
  });
  const bootstrapped = authService.isBootstrapped();
  checks.push({
    name: 'owner-auth',
    ok: bootstrapped || isMock,
    detail:
      !isMock && !hasPersistentDb
        ? 'skipped (no local DB at /data; pass --db-path or run inside container)'
        : bootstrapped
          ? 'owner passkey/TOTP enrolled'
          : 'not bootstrapped yet (run `auth bootstrap`)',
    warnOnly: true,
  });

  for (const c of checks) {
    const safeDetail = redactor.redactString(c.detail).text;
    const label = c.ok ? 'OK  ' : c.warnOnly ? 'WARN' : 'FAIL';
    process.stdout.write(`${label} ${c.name}: ${safeDetail}\n`);
  }
  deps.db.close();
  return checks.every((c) => c.ok || c.warnOnly) ? 0 : 1;
}

async function runBootstrap(args: CliArgs): Promise<number> {
  const redactor = new Redactor();
  activeRedactor = redactor;
  const envMap = await buildEnvMap(args.envFile);
  const config = args.configPath ? await loadConfig(args.configPath, envMap, redactor) : undefined;
  const deps = createGatewayDeps({
    config,
    dbPath: args.dbPath,
    mock: args.mock || !config,
    redactor,
  });
  const rpId = new URL(deps.config.server.publicUrl).hostname;
  const authService = new OwnerAuthService(deps.db, {
    rpId,
    rpName: 'homemcp',
    origin: deps.config.server.publicUrl,
    secretKey: deps.config.auth.secretKey,
    ownerName: deps.config.auth.owner.name,
  });

  if (authService.isBootstrapped() && !args.force) {
    process.stderr.write(
      'Owner already bootstrapped. Re-run with --force only if adding/recovering credentials.\n',
    );
    deps.db.close();
    return 1;
  }

  const { rawToken, expiresAt } = deps.pats.issueBootstrapToken();
  const base = deps.config.server.publicUrl.replace(/\/+$/, '');
  process.stdout.write(
    `One-time bootstrap URL (expires ${expiresAt}):\n${base}/account/bootstrap?token=${rawToken}\n`,
  );
  deps.db.close();
  return 0;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.command === 'help') {
    printHelp();
    return;
  }
  if (args.command === 'version') {
    process.stdout.write('homemcp 0.1.0\n');
    return;
  }
  if (args.command === 'init') {
    process.exit(await runInit(args));
  }
  if (args.command === 'config-validate') {
    process.exit(await runConfigValidate(args));
  }
  if (args.command === 'doctor') {
    process.exit(await runDoctor(args));
  }
  if (args.command === 'auth-bootstrap') {
    process.exit(await runBootstrap(args));
  }

  const redactor = new Redactor();
  activeRedactor = redactor;
  const envMap = await buildEnvMap(args.envFile);
  const config = args.configPath ? await loadConfig(args.configPath, envMap, redactor) : undefined;
  const isMock = args.mock || !config;

  if (!isMock && config && config.auth.mode !== 'dev') {
    const errors = auditConfigSecurity(config, { allowInsecureLocal: args.allowInsecure }).filter(
      (i) => i.severity === 'error',
    );
    if (errors.length > 0) {
      const summary = errors.map((e) => `[${e.code}] ${e.path}: ${e.message}`).join('\n  ');
      throw new Error(
        `Refusing to start live gateway due to security config errors:\n  ${summary}`,
      );
    }
  }

  const deps = createGatewayDeps({ config, dbPath: args.dbPath, mock: isMock, redactor });

  if (args.transport === 'http') {
    const httpHandle = await startHttpGateway(deps);
    process.stderr.write(
      `homemcp HTTP gateway listening on ${httpHandle.baseUrl} (${deps.isMock ? 'mock' : 'live'})\n`,
    );
    const shutdown = (): void => {
      void httpHandle.close().finally(() => {
        deps.db.close();
        process.exit(0);
      });
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    return;
  }

  const server = buildMcpServer(deps, { toolsetFilter: args.toolsets });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`homemcp stdio server ready (${deps.isMock ? 'mock' : 'live'})\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = activeRedactor.redactString(rawMsg).text;
    process.stderr.write(`homemcp fatal: ${safeMsg}\n`);
    process.exit(1);
  });
}
