import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

interface ZipEntry {
  name: string;
  data: Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: readonly ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const compressed = deflateRawSync(entry.data, { level: 9 });
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0x21, 12); // mod date (deterministic)
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8 flag
    central.writeUInt16LE(8, 10); // deflate
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function parseRepoUrlFlag(argv: readonly string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--repo-url' && argv[i + 1]) {
      return argv[i + 1]!.trim().replace(/\/+$/, '');
    }
  }
  const envUrl = process.env['HOMEMCP_REPO_URL']?.trim();
  return envUrl ? envUrl.replace(/\/+$/, '') : undefined;
}

function walkFiles(baseDir: string, repoUrl?: string, relPrefix = ''): ZipEntry[] {
  const out: ZipEntry[] = [];
  for (const name of readdirSync(baseDir).sort()) {
    const full = path.join(baseDir, name);
    const rel = relPrefix ? `${relPrefix}/${name}` : name;
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full, repoUrl, rel));
    } else if (st.isFile()) {
      let data = readFileSync(full);
      if (repoUrl && (rel.endsWith('.md') || rel.endsWith('.json'))) {
        const replaced = data.toString('utf8').replaceAll('<homemcp-repo-url>', repoUrl);
        data = Buffer.from(replaced, 'utf8');
      }
      out.push({ name: rel, data });
    }
  }
  return out;
}

function main(): void {
  const rootDir = process.cwd();
  const skillDir = path.join(rootDir, 'skills', 'homemcp');
  const pkgJson = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    version?: string;
  };
  const version = pkgJson.version ?? '0.1.0';

  // Ensure the repository secret/privacy check passes before packaging
  execFileSync(
    process.execPath,
    [path.join(rootDir, 'node_modules/tsx/dist/cli.mjs'), 'scripts/check-secrets.ts'],
    {
      stdio: 'inherit',
    },
  );

  const repoUrl = parseRepoUrlFlag(process.argv.slice(2));
  const entries = walkFiles(skillDir, repoUrl, 'homemcp');
  if (!entries.some((e) => e.name === 'homemcp/SKILL.md')) {
    throw new Error('skills/homemcp/SKILL.md is missing');
  }

  const outDir = path.join(rootDir, 'dist-release');
  mkdirSync(outDir, { recursive: true });
  const zipName = `homemcp-skill-v${version}.zip`;
  const zipPath = path.join(outDir, zipName);
  const zipBytes = buildZip(entries);
  writeFileSync(zipPath, zipBytes);

  const sha256 = createHash('sha256').update(zipBytes).digest('hex');
  writeFileSync(`${zipPath}.sha256`, `${sha256}  ${zipName}\n`, 'utf8');

  process.stdout.write(
    `Packaged ${entries.length} skill files${repoUrl ? ` (repo URL: ${repoUrl})` : ''} -> ${zipPath} (${zipBytes.length} bytes, sha256: ${sha256})\n`,
  );
}

main();
