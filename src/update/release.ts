import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

/** The releases install.sh reads, with the same override for a mirror or a local directory. */
const releases = () =>
  process.env.ARGOS_RELEASE_BASE ?? 'https://github.com/AraneaDev/argos/releases';

/** One small text file of a release. Nothing about this machine goes along. */
async function releaseFile(release: string, file: string, timeoutMs: number): Promise<string> {
  const base = releases();
  if (base.startsWith('/')) return readFile(`${base}/${file}`, 'utf8');
  if (!base.startsWith('https://')) throw Error('Unsupported release address');
  const response = await fetch(`${base}/${release}/${file}`, {
    headers: { 'user-agent': 'argos' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw Error('Release unavailable');
  return response.text();
}

/** SHA256SUMS as checksum per file name. */
function checksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    const [, sum, file] = /^([a-f0-9]{64}) [ *](\S+)$/.exec(line.trim()) ?? [];
    if (sum && file) sums.set(file, sum);
  }
  return sums;
}

/** The version of the latest release, from the file the installer starts with. */
export async function latestVersion(timeoutMs: number): Promise<string> {
  const sums = checksums(await releaseFile('latest/download', 'SHA256SUMS', timeoutMs));
  for (const file of sums.keys()) {
    const version = /^argos-mcp-(\d+\.\d+\.\d+)\.tgz$/.exec(file)?.[1];
    if (version) return version;
  }
  throw Error('No version in this release');
}

/** The installer of exactly this release, refused when it does not match its checksum. */
export async function installerOf(version: string): Promise<string> {
  const release = `download/v${version}`;
  const [sums, script] = await Promise.all([
    releaseFile(release, 'SHA256SUMS', 30000),
    releaseFile(release, 'install.sh', 30000),
  ]);
  if (createHash('sha256').update(script).digest('hex') !== checksums(sums).get('install.sh'))
    throw Error('The checksum of the installer is wrong');
  return script;
}
