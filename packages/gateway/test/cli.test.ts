import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCliArgs, runConfigValidate, runDoctor, runInit } from '../src/cli.js';
import { runInitWizard } from '../src/cli/init.js';

describe('CLI onboarding, validation, and doctor', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const d of tempDirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('parses init, config validate, doctor, and help flags cleanly', () => {
    const initArgs = parseCliArgs([
      'init',
      '--dir',
      '/tmp/hm',
      '--profile',
      'minimal',
      '--public-url',
      'https://mcp.example.com',
      '--non-interactive',
      '--force',
    ]);
    expect(initArgs.command).toBe('init');
    expect(initArgs.profile).toBe('minimal');
    expect(initArgs.publicUrl).toBe('https://mcp.example.com');
    expect(initArgs.nonInteractive).toBe(true);
    expect(initArgs.force).toBe(true);

    const valArgs = parseCliArgs([
      'config',
      'validate',
      '--config',
      './homemcp.config.yaml',
      '--env-file',
      './.env',
      '--strict',
    ]);
    expect(valArgs.command).toBe('config-validate');
    expect(valArgs.envFile).toBe('./.env');
    expect(valArgs.strict).toBe(true);

    expect(parseCliArgs(['--help']).command).toBe('help');
    expect(parseCliArgs(['--version']).command).toBe('version');
  });

  it('scaffolds a hardened deployment via `init` that passes strict `config validate`', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'homemcp-init-'));
    tempDirs.push(dir);

    const res = await runInitWizard({
      dir,
      profile: 'minimal',
      publicUrl: 'https://homemcp.example.com',
      ownerName: 'Homelab Owner',
      stacksRoot: '/srv/homelab/stacks',
      mediaRoot: '/srv/homelab/media',
      sharesRoot: '/srv/homelab/shares',
      homemcpGid: '998',
      force: false,
      nonInteractive: true,
    });

    expect(res.toolsets).toEqual(['core', 'system', 'docker', 'auth']);

    const envText = await readFile(res.envPath, 'utf8');
    expect(envText).toMatch(/^HOMEMCP_SECRET_KEY=[0-9a-f]{64}$/m);
    expect(envText).toMatch(/^HOMEMCPD_HMAC_SECRET=[0-9a-f]{64}$/m);
    expect(envText).toContain('HOMEMCP_GID=998');

    const agentText = await readFile(res.agentConfigPath, 'utf8');
    expect(agentText).toContain('/srv/homelab/stacks');

    if (process.platform !== 'win32') {
      const st = await stat(res.envPath);
      expect(st.mode & 0o777).toBe(0o600);
    }

    // Refuses overwrite without --force
    await expect(
      runInitWizard({
        dir,
        profile: 'minimal',
        publicUrl: 'https://homemcp.example.com',
        ownerName: 'Homelab Owner',
        stacksRoot: '/srv/homelab/stacks',
        mediaRoot: '/srv/homelab/media',
        sharesRoot: '/srv/homelab/shares',
        homemcpGid: '998',
        force: false,
        nonInteractive: true,
      }),
    ).rejects.toThrow(/Refusing to overwrite/i);

    // Passes strict config validate cleanly
    const exitCode = await runConfigValidate(
      parseCliArgs([
        'config',
        'validate',
        '--config',
        res.configPath,
        '--env-file',
        res.envPath,
        '--strict',
      ]),
    );
    expect(exitCode).toBe(0);
  });

  it('runInit CLI returns 0 without leaking generated secret hex values', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'homemcp-cli-init-'));
    tempDirs.push(dir);
    let captured = '';
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: string | Uint8Array): boolean => {
      captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    };

    try {
      const code = await runInit(
        parseCliArgs(['init', '--dir', dir, '--profile', 'standard', '--non-interactive']),
      );
      expect(code).toBe(0);
    } finally {
      process.stdout.write = origWrite;
    }

    const envText = await readFile(path.join(dir, '.env'), 'utf8');
    const secretMatch = /^HOMEMCP_SECRET_KEY=([0-9a-f]{64})$/m.exec(envText);
    const hmacMatch = /^HOMEMCPD_HMAC_SECRET=([0-9a-f]{64})$/m.exec(envText);
    expect(secretMatch).not.toBeNull();
    expect(hmacMatch).not.toBeNull();
    expect(captured).not.toContain(secretMatch![1]!);
    expect(captured).not.toContain(hmacMatch![1]!);
  });

  it('runs expanded doctor in mock mode across all connectors', async () => {
    let captured = '';
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: string | Uint8Array): boolean => {
      captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    };

    try {
      const code = await runDoctor(parseCliArgs(['doctor', '--mock']));
      expect(code).toBe(0);
    } finally {
      process.stdout.write = origWrite;
    }

    for (const service of [
      'agent',
      'docker-socket-proxy',
      'npm',
      'cloudflare',
      'vaultwarden',
      'navidrome',
      'naviload',
      'jellyfin',
      'qbittorrent',
      'jackett',
      'apps',
      'owner-auth',
    ]) {
      expect(captured).toContain(service);
    }
  });

  it('runs doctor against a real scaffolded config outside Docker without crashing on missing /data', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'homemcp-doctor-host-'));
    tempDirs.push(dir);
    const res = await runInitWizard({
      dir,
      profile: 'minimal',
      publicUrl: 'https://homemcp.example.com',
      ownerName: 'Owner',
      stacksRoot: '/srv/homelab/stacks',
      mediaRoot: '/srv/homelab/media',
      sharesRoot: '/srv/homelab/shares',
      homemcpGid: '1000',
      force: false,
      nonInteractive: true,
    });

    let captured = '';
    const origWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: string | Uint8Array): boolean => {
      captured += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      return true;
    };

    try {
      // Agent & docker-socket-proxy aren't running in unit test env, so exit code is 1,
      // but doctor must not crash on `/data/homemcp.db` and must pass `config-security`.
      const code = await runDoctor(
        parseCliArgs(['doctor', '--config', res.configPath, '--env-file', res.envPath]),
      );
      expect(code).toBe(1);
    } finally {
      process.stdout.write = origWrite;
    }

    expect(captured).toContain('OK   config-security: 0 warning(s)');
    expect(captured).toContain('owner-auth:');
  });
});
