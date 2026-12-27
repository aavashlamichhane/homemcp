import { readFile, stat } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import * as z from 'zod/v4';
import { ConfigError } from './errors.js';
import type { Redactor } from './redact.js';
import { TOOLSET_NAMES } from './types.js';

const ToolsetEnum = z.enum(TOOLSET_NAMES);

const EnvRefSchema = z.string().min(1);

const ComposeAllowEntrySchema = z
  .object({
    network_mode_host: z.boolean().optional(),
    docker_sock: z.boolean().optional(),
    cap_add: z.array(z.string()).optional(),
    devices: z.array(z.string()).optional(),
  })
  .strict();

export const HomemcpConfigSchema = z
  .object({
    server: z
      .object({
        publicUrl: z.string().url(),
        mcpPath: z.string().default('/mcp'),
        listen: z.string().default('0.0.0.0:8790'),
        allowedHosts: z.array(z.string()).default([]),
        trustProxy: z.boolean().default(true),
        toolsets: z.array(ToolsetEnum).default([...TOOLSET_NAMES]),
        devToken: z.string().optional(),
      })
      .strict(),
    auth: z
      .object({
        mode: z.enum(['builtin', 'oidc', 'dev']).default('builtin'),
        issuer: z.string().url(),
        owner: z
          .object({
            name: z.string().min(1),
          })
          .strict(),
        accessTokenTtl: z.string().default('15m'),
        refreshTokenTtl: z.string().default('30d'),
        clientRegistration: z
          .object({
            cimd: z.boolean().default(true),
            dcr: z.boolean().default(true),
          })
          .strict()
          .default({ cimd: true, dcr: true }),
        stepUpMaxAge: z.string().default('5m'),
        secretKey: EnvRefSchema,
      })
      .strict(),
    agent: z
      .object({
        socket: z.string().default('/run/homemcpd/homemcpd.sock'),
        url: z.string().url().optional(),
        hmacSecret: EnvRefSchema,
      })
      .strict(),
    policy: z
      .object({
        protectedContainers: z.array(z.string()).default([]),
        protectedUnits: z.array(z.string()).default([]),
        allowedUnits: z.array(z.string()).default([]),
        knownNoise: z
          .array(z.string())
          .default(['SystemCMOS', 'AE_NOT_EXIST', "Invalid key 'SYSFS'"]),
        roots: z
          .object({
            stacks: z.string().min(1),
            extraStackRoots: z.array(z.string()).default([]),
            media: z.string().min(1),
            shares: z.array(z.string()).default([]),
          })
          .strict(),
        compose: z
          .object({
            allow: z.record(z.string(), ComposeAllowEntrySchema).default({}),
            defaultLimits: z
              .object({
                mem_limit: z.string().default('512m'),
                pids_limit: z.number().int().positive().default(256),
              })
              .strict()
              .default({ mem_limit: '512m', pids_limit: 256 }),
          })
          .strict()
          .default({ allow: {}, defaultLimits: { mem_limit: '512m', pids_limit: 256 } }),
      })
      .strict(),
    modules: z
      .object({
        docker: z
          .object({
            socketProxy: z.string().url(),
          })
          .strict()
          .optional(),
        network: z
          .object({
            npm: z
              .object({
                url: z.string().url(),
                email: EnvRefSchema,
                password: EnvRefSchema,
              })
              .strict()
              .optional(),
            cloudflare: z
              .object({
                accountId: EnvRefSchema,
                tunnelId: EnvRefSchema,
                apiToken: EnvRefSchema,
                zones: z.array(z.string()).default([]),
                originService: z.string().url().default('http://192.0.2.10'),
              })
              .strict()
              .optional(),
          })
          .strict()
          .optional(),
        apps: z
          .object({
            checks: z
              .array(
                z
                  .object({
                    name: z.string().min(1),
                    url: z.string().url(),
                  })
                  .strict(),
              )
              .default([]),
          })
          .strict()
          .optional(),
        backup: z
          .object({
            statusDir: z.string().default('/var/lib/homemcp/backup'),
            budgetBytes: z.number().int().positive().default(7_000_000_000),
            sets: z
              .record(
                z.string(),
                z
                  .object({
                    rpo: z.string().min(1),
                  })
                  .strict(),
              )
              .default({}),
          })
          .strict()
          .optional(),
        vaultwarden: z
          .object({
            url: z.string().url(),
            container: z.string().default('vaultwarden'),
            publicUrl: z.string().url(),
          })
          .strict()
          .optional(),
        navidrome: z
          .object({
            url: z.string().url(),
            user: EnvRefSchema,
            password: EnvRefSchema,
          })
          .strict()
          .optional(),
        naviload: z
          .object({
            url: z.string().url(),
            token: EnvRefSchema,
          })
          .strict()
          .optional(),
        jellyfin: z
          .object({
            url: z.string().url(),
            apiKey: EnvRefSchema,
            pathMappings: z
              .array(
                z
                  .object({
                    containerPrefix: z.string().min(1),
                    hostPrefix: z.string().min(1),
                  })
                  .strict(),
              )
              .default([]),
          })
          .strict()
          .optional(),
        qbittorrent: z
          .object({
            url: z.string().url(),
            user: EnvRefSchema,
            password: EnvRefSchema,
            categories: z.record(z.string(), z.string()).default({}),
          })
          .strict()
          .optional(),
        jackett: z
          .object({
            url: z.string().url(),
            apiKey: EnvRefSchema,
            defaultTimeoutSeconds: z.number().int().min(5).max(120).default(55),
            excludeIndexers: z.array(z.string()).default([]),
          })
          .strict()
          .optional(),
        alerts: z
          .object({
            ntfy: z
              .object({
                url: EnvRefSchema,
                token: EnvRefSchema.optional(),
              })
              .strict()
              .optional(),
            healthchecks: z
              .object({
                pingUrl: EnvRefSchema.optional(),
              })
              .strict()
              .optional(),
            digestCron: z.string().default('0 8 * * *'),
            timezone: z.string().default('UTC'),
          })
          .strict()
          .optional(),
      })
      .strict(),
  })
  .strict();

export type HomemcpConfig = z.infer<typeof HomemcpConfigSchema>;

const SECRET_FIELD_NAMES = new Set([
  'secretKey',
  'hmacSecret',
  'password',
  'apiToken',
  'token',
  'apiKey',
  'devToken',
  'url', // for ntfy topic URL which is secret-like
]);

export function resolveEnvRefs(
  raw: unknown,
  env: Record<string, string | undefined>,
  redactor?: Redactor,
): unknown {
  const walk = (node: unknown, keyHint?: string): unknown => {
    if (typeof node === 'string') {
      if (node.startsWith('env:')) {
        const varName = node.slice(4).trim();
        if (!varName) {
          throw new ConfigError('Invalid empty env: reference');
        }
        const val = env[varName];
        if (val === undefined || val === '') {
          throw new ConfigError(`Missing required environment variable: ${varName}`);
        }
        if (/[\r\n]/.test(val)) {
          throw new ConfigError(
            `Environment variable ${varName} contains invalid newline characters`,
          );
        }
        if (
          redactor &&
          keyHint &&
          (SECRET_FIELD_NAMES.has(keyHint) || /(secret|token|password|key|pingUrl)/i.test(keyHint))
        ) {
          redactor.registerSecret(val);
        }
        return val;
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walk(v, k);
      }
      return out;
    }
    return node;
  };
  return walk(raw);
}

export function parseConfigObject(
  raw: unknown,
  env: Record<string, string | undefined> = process.env,
  redactor?: Redactor,
): HomemcpConfig {
  const parsed = HomemcpConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('; ');
    throw new ConfigError(`Invalid homemcp configuration: ${issues}`);
  }
  const resolved = resolveEnvRefs(parsed.data, env, redactor);
  return resolved as HomemcpConfig;
}

export async function loadConfig(
  filePath: string,
  env: Record<string, string | undefined> = process.env,
  redactor?: Redactor,
): Promise<HomemcpConfig> {
  let rawText: string;
  try {
    rawText = await readFile(filePath, 'utf8');
  } catch (err) {
    throw new ConfigError(
      `Failed to read config file ${filePath}: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }
  let parsedYaml: unknown;
  try {
    parsedYaml = parseYaml(rawText);
  } catch (err) {
    throw new ConfigError(
      `Failed to parse YAML config ${filePath}: ${err instanceof Error ? err.message : 'invalid YAML'}`,
    );
  }
  return parseConfigObject(parsedYaml, env, redactor);
}

export function parseDurationMs(expr: string): number {
  const m = /^(\d+)\s*(s|m|h|d)$/i.exec(expr.trim());
  if (!m) {
    throw new ConfigError(`Invalid duration string: ${expr}`);
  }
  const num = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  const mult = unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
  return num * mult;
}

export interface ConfigSecurityIssue {
  severity: 'error' | 'warning';
  code: string;
  path: string;
  message: string;
}

const PLACEHOLDER_SECRET_RE =
  /^(?:replace[-_]?with[-_].*|changeme|change[-_]?me|your[-_].*|example[-_].*|todo|xxx+|placeholder)$/i;

export function isPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_SECRET_RE.test(trimmed)) return true;
  if (trimmed.toLowerCase().includes('replace-with-')) return true;
  return false;
}

function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
  } catch {
    return false;
  }
}

export function auditConfigSecurity(
  config: HomemcpConfig,
  opts?: { allowInsecureLocal?: boolean | undefined },
): ConfigSecurityIssue[] {
  const issues: ConfigSecurityIssue[] = [];
  const allowLocal = opts?.allowInsecureLocal ?? false;
  const isDevMode = config.auth.mode === 'dev';

  if (isPlaceholderSecret(config.auth.secretKey)) {
    issues.push({
      severity: 'error',
      code: 'PLACEHOLDER_SECRET',
      path: 'auth.secretKey',
      message:
        'auth.secretKey looks like an unreplaced placeholder; generate 32+ random bytes (e.g. openssl rand -hex 32).',
    });
  } else if (!isDevMode && config.auth.secretKey.length < 32) {
    issues.push({
      severity: 'error',
      code: 'WEAK_SECRET',
      path: 'auth.secretKey',
      message: 'auth.secretKey must be at least 32 characters in non-dev mode.',
    });
  }

  if (isPlaceholderSecret(config.agent.hmacSecret)) {
    issues.push({
      severity: 'error',
      code: 'PLACEHOLDER_SECRET',
      path: 'agent.hmacSecret',
      message:
        'agent.hmacSecret looks like an unreplaced placeholder; generate 32+ random bytes shared with homemcpd.',
    });
  } else if (!isDevMode && config.agent.hmacSecret.length < 32) {
    issues.push({
      severity: 'error',
      code: 'WEAK_SECRET',
      path: 'agent.hmacSecret',
      message: 'agent.hmacSecret must be at least 32 characters in non-dev mode.',
    });
  }

  const publicUrlIsLocal = isLocalhostUrl(config.server.publicUrl);
  if (!config.server.publicUrl.startsWith('https://') && !(allowLocal && publicUrlIsLocal)) {
    issues.push({
      severity: publicUrlIsLocal ? 'warning' : 'error',
      code: 'INSECURE_PUBLIC_URL',
      path: 'server.publicUrl',
      message:
        'server.publicUrl must use https:// for remote deployments (required for WebAuthn passkeys and OAuth 2.1).',
    });
  }

  const issuerIsLocal = isLocalhostUrl(config.auth.issuer);
  if (!config.auth.issuer.startsWith('https://') && !(allowLocal && issuerIsLocal)) {
    issues.push({
      severity: issuerIsLocal ? 'warning' : 'error',
      code: 'INSECURE_ISSUER',
      path: 'auth.issuer',
      message: 'auth.issuer must use https:// for remote deployments.',
    });
  }

  if (isDevMode && !publicUrlIsLocal) {
    issues.push({
      severity: 'error',
      code: 'DEV_AUTH_ON_PUBLIC_URL',
      path: 'auth.mode',
      message: 'auth.mode "dev" must never be used with a non-localhost server.publicUrl.',
    });
  }

  if (config.server.trustProxy && config.server.allowedHosts.length === 0) {
    issues.push({
      severity: 'warning',
      code: 'EMPTY_ALLOWED_HOSTS',
      path: 'server.allowedHosts',
      message:
        'server.allowedHosts is empty while trustProxy is enabled; specify your exact hostname(s) to prevent Host-header spoofing.',
    });
  }

  const moduleSecrets: Array<{ path: string; value: string | undefined }> = [
    { path: 'modules.network.npm.password', value: config.modules.network?.npm?.password },
    {
      path: 'modules.network.cloudflare.apiToken',
      value: config.modules.network?.cloudflare?.apiToken,
    },
    { path: 'modules.navidrome.password', value: config.modules.navidrome?.password },
    { path: 'modules.naviload.token', value: config.modules.naviload?.token },
    { path: 'modules.jellyfin.apiKey', value: config.modules.jellyfin?.apiKey },
    { path: 'modules.qbittorrent.password', value: config.modules.qbittorrent?.password },
    { path: 'modules.jackett.apiKey', value: config.modules.jackett?.apiKey },
    { path: 'modules.alerts.ntfy.url', value: config.modules.alerts?.ntfy?.url },
  ];

  for (const item of moduleSecrets) {
    if (item.value !== undefined && isPlaceholderSecret(item.value)) {
      issues.push({
        severity: 'error',
        code: 'PLACEHOLDER_SECRET',
        path: item.path,
        message: `${item.path} contains a placeholder value; set a real credential or remove the unused module.`,
      });
    }
  }

  if (config.policy.protectedContainers.length === 0) {
    issues.push({
      severity: 'warning',
      code: 'NO_PROTECTED_CONTAINERS',
      path: 'policy.protectedContainers',
      message:
        'policy.protectedContainers is empty; protect critical containers such as homemcp, homemcp-socket-proxy, and your reverse proxy/tunnel.',
    });
  }

  if (!config.policy.protectedUnits.includes('homemcpd.service')) {
    issues.push({
      severity: 'warning',
      code: 'UNPROTECTED_AGENT_UNIT',
      path: 'policy.protectedUnits',
      message: 'policy.protectedUnits should include "homemcpd.service" and "ssh.service".',
    });
  }

  return issues;
}

export function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = withoutExport.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let val = withoutExport.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export async function auditEnvFilePermissions(filePath: string): Promise<ConfigSecurityIssue[]> {
  if (process.platform === 'win32') return [];
  try {
    const st = await stat(filePath);
    const mode = st.mode & 0o777;
    if ((mode & 0o077) !== 0) {
      return [
        {
          severity: 'error',
          code: 'INSECURE_ENV_PERMISSIONS',
          path: filePath,
          message: `Env file ${filePath} has mode 0${mode.toString(8)}; restrict to 0600 (chmod 600 ${filePath}).`,
        },
      ];
    }
  } catch (err) {
    return [
      {
        severity: 'warning',
        code: 'ENV_FILE_STAT_FAILED',
        path: filePath,
        message: `Could not inspect permissions of ${filePath}: ${err instanceof Error ? err.message : 'unknown error'}`,
      },
    ];
  }
  return [];
}
