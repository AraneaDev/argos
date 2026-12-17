import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openRuntime } from '../../../src/service/runtime.js';
import { importForm } from '../../../src/ui/import.js';
import { createImporter } from '../../../src/migration/import.js';
import { loadConfiguration } from '../../../src/utils/config.js';
import type { SecretRef } from '../../../src/credentials/providers.js';

let home: string,
  path: string,
  runtime: Awaited<ReturnType<typeof openRuntime>>,
  importer: ReturnType<typeof createImporter>;
const key = randomBytes(32);
const source = `[database.pg]
type=postgresql
username=user
host=pg
password=canary123
ssl=true
ssl_verify=true
require_readonly_role=true
redaction_enabled=true
redaction_rules=email:partial_mask
mcp_configurable=true
[database.cloud]
type=mssql
authentication=azure-cli
host=cloud
[database.local]
type=sqlite
file=data.db
select_only=false
[database.my]
type=mysql
host=my
username=user
ssh_host=bastion
ssh_username=ssh
ssh_private_key=keyfile
ssh_passphrase=canary456
timeout=4567
[extension]
max_rows=17
query_timeout=1234
max_batch_size=2
[security]
max_joins=4
`;
function hash() {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-import-'));
  mkdirSync(join(home, 'legacy'));
  writeFileSync(join(home, 'keyfile'), 'fake key', { mode: 0o600 });
  path = join(home, 'legacy', 'config.ini');
  writeFileSync(path, source, { mode: 0o600 });
  runtime = await openRuntime(home);
  runtime.providers.vault.initialize(key);
  importer = createImporter(runtime, 'vault', home);
});
afterEach(() => {
  runtime.close();
  rmSync(home, { recursive: true, force: true });
});
async function commit(file = path) {
  const p = await importer.previewImport(file);
  await importer.commitImport(p, p.confirmationIds);
}
test('four adapters preserve settings, separate identities, leave source and legacy history usable', async () => {
  const p = await importer.previewImport(path);
  expect(JSON.stringify(p)).not.toMatch(/canary|keyfile/);
  expect(p.history).toBe(join(home, 'legacy', '.argos'));
  await importer.commitImport(JSON.parse(JSON.stringify(p)), p.confirmationIds);
  const store = runtime.stores.config;
  const rows = store
    .entries<{
      name: string;
      enabled: boolean;
      credentials: { database: SecretRef; ssh: SecretRef };
    }>('connection:')
    .map(([, row]) => row);
  expect(rows).toHaveLength(4);
  expect(rows.every((row) => !row.enabled)).toBe(true);
  expect(JSON.stringify(store.entries())).not.toMatch(/canary|keyfile|mcp_configurable/);
  const row = (name: string) => rows.find((r) => r.name === name)!;
  expect(row('pg')).toMatchObject({
    config: {
      ssl: true,
      ssl_verify: true,
      require_readonly_role: true,
      max_rows: 17,
      query_timeout: 1234,
      redaction: { rules: [{ field_pattern: 'email' }] },
    },
    security: { max_joins: 4 },
    extension: { max_batch_size: 2 },
  });
  expect(row('local')).toMatchObject({
    config: { file: join(home, 'data.db'), select_only: false },
  });
  expect(row('my')).toMatchObject({
    config: { timeout: 4567, ssh_host: 'bastion', ssh_strict_host_key_checking: true },
  });
  expect(store.get('identity:' + row('cloud').credentials.database.id)).toMatchObject({
    provider: 'azure-cli',
    adapter: 'sqlserver',
  });
  const resolve = async (ref: SecretRef) =>
    Buffer.from(await runtime.providers.resolveSecret(ref)).toString();
  expect(await resolve(row('pg').credentials.database)).toBe('canary123');
  expect(JSON.parse(await resolve(row('my').credentials.ssh))).toEqual({
    ssh_private_key: join(home, 'keyfile'),
    ssh_passphrase: 'canary456',
  });
  expect(loadConfiguration(path).databases.pg.password).toBe('canary123');
  expect(runtime.stores.activity.entries()).toEqual([]);
});
test('second path requires fresh consent for the whole enabled set', async () => {
  await commit();
  const second = join(home, 'second.ini');
  writeFileSync(second, '[database.extra]\ntype=sqlite\nfile=:memory:', { mode: 0o600 });
  runtime.stores.config.set('connection:existing', { name: 'shared', enabled: true });
  expect(importer.isMapped(path)).toBe(true);
  expect(importer.isMapped(second)).toBe(false);
  const p = await importer.previewImport(second);
  expect(p.shared).toEqual([{ name: 'shared', id: 'existing' }]);
  await expect(
    importer.commitImport(
      p,
      p.confirmationIds.filter((id) => id !== 'existing')
    )
  ).rejects.toThrow();
  expect(importer.isMapped(second)).toBe(false);
  await commit(second);
  expect(importer.isMapped(second)).toBe(true);
});
test('rejects altered preview, stale revision, changed file and duplicate names', async () => {
  let p = await importer.previewImport(path);
  await expect(
    importer.commitImport({ ...p, connections: [] }, p.confirmationIds)
  ).rejects.toThrow();
  p = await importer.previewImport(path);
  runtime.stores.config.set('revision', 1);
  await expect(importer.commitImport(p, p.confirmationIds)).rejects.toThrow();
  p = await importer.previewImport(path);
  writeFileSync(path, source + '[database.pg]\nhost=other\n');
  await expect(importer.commitImport(p, p.confirmationIds)).rejects.toThrow();
  expect((await importer.previewImport(path)).conflicts.length).toBeGreaterThan(0);
  await expect(commit()).rejects.toThrow();
  writeFileSync(path, source);
  runtime.stores.config.set('connection:existing', { name: 'PG', enabled: false });
  await expect(commit()).rejects.toThrow();
  expect(importer.isMapped(path)).toBe(false);
});
test('interruption after staging, locked recovery and repeat import only remove owned entries', async () => {
  const sourceHashBefore = hash();
  const other = await runtime.providers.stage('vault', randomUUID(), Buffer.from('other'));
  const stage = runtime.providers.stage;
  jest.spyOn(runtime.providers, 'stage').mockImplementationOnce(async (...args) => {
    await stage(...args);
    runtime.providers.vault.lock();
    throw new Error('interrupted');
  });
  await expect(commit()).rejects.toThrow();
  expect(runtime.stores.config.entries('connection:')).toHaveLength(0);
  expect(importer.isMapped(path)).toBe(false);
  runtime.close();
  runtime = await openRuntime(home);
  importer = createImporter(runtime, 'vault', home);
  await expect(importer.recover()).rejects.toThrow();
  runtime.providers.vault.unlock(key);
  await commit();
  await commit();
  const duplicateCount = runtime.stores.config.entries('connection:').length - 4;
  const orphanCount = runtime.stores.config.entries('vault:v1:').length - 4;
  const sourceHashAfter = hash();
  expect([sourceHashAfter, duplicateCount, orphanCount]).toEqual([sourceHashBefore, 0, 0]);
  expect(Buffer.from(await runtime.providers.resolveSecret(other)).toString()).toBe('other');
  expect(runtime.stores.config.get('revision')).toBe(1);
});

test('changed source during staging rolls back all credentials', async () => {
  const stage = runtime.providers.stage;
  jest.spyOn(runtime.providers, 'stage').mockImplementationOnce(async (...args) => {
    const ref = await stage(...args);
    writeFileSync(path, source + '\n');
    return ref;
  });
  await expect(commit()).rejects.toThrow('changed');
  expect(runtime.stores.config.entries().map(([name]) => name)).toEqual(['vault:v1:check']);
});

test('failed publication rolls back mappings, owner metadata and credentials', async () => {
  const store = runtime.stores.config;
  const set = store.set;
  jest.spyOn(store, 'set').mockImplementation((name, value) => {
    if (name === 'revision') throw new Error('injected failure');
    set(name, value);
  });
  await expect(commit()).rejects.toThrow('injected');
  expect(store.entries().map(([name]) => name)).toEqual(['vault:v1:check']);
});

test('unsupported settings and malformed values never disclose their contents', async () => {
  writeFileSync(path, source + 'unrecognized=hidden-canary\n');
  const p = await importer.previewImport(path);
  expect(p.unsupported).toContain('unrecognized');
  expect(JSON.stringify(p)).not.toContain('hidden-canary');
  await expect(importer.commitImport(p, p.confirmationIds)).rejects.toThrow('unsupported');
  writeFileSync(path, source.replace('select_only=false', 'select_only=hidden-canary'));
  await expect(importer.previewImport(path)).rejects.toThrow(
    /^Cannot read legacy configuration. Check the explicit path and INI settings\.$/
  );
  expect(importer.isMapped(path)).toBe(false);
});

test('guided setup only publishes after explicit consent and preserves inline PuTTY credentials', async () => {
  const inline = 'PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\nComment: secret-canary';
  writeFileSync(path, source.replace('keyfile', JSON.stringify(inline)));
  const before = hash();
  const form = importForm(importer);
  const review = await form.preview(path);
  expect(JSON.stringify(review)).not.toMatch(/PuTTY|canary/);
  expect(review.connections).toHaveLength(4);
  form.cancel();
  await expect(form.confirm(review.confirmationIds)).rejects.toThrow();
  expect(importer.isMapped(path)).toBe(false);
  await form.confirm((await form.preview(path)).confirmationIds);
  const rows = runtime.stores.config.entries<{ credentials: { ssh?: SecretRef } }>('connection:');
  const ssh = rows.find(([, r]) => r.credentials.ssh)![1].credentials.ssh!;
  const value = Buffer.from(await runtime.providers.resolveSecret(ssh)).toString();
  expect(JSON.parse(value).ssh_private_key).toBe(inline);
  expect(hash()).toBe(before);
});

test('missing key path blocks publication without exposing ambiguous content', async () => {
  writeFileSync(path, source.replace('keyfile', 'missing-key-canary'));
  const p = await importer.previewImport(path);
  expect(p.conflicts).toContain('Ambiguous SSH key for my');
  expect(JSON.stringify(p)).not.toContain('missing-key-canary');
  await expect(importer.commitImport(p, p.confirmationIds)).rejects.toThrow('conflicts');
  expect(importer.isMapped(path)).toBe(false);
});
test('unsafe legacy SSH listeners block import with a loopback explanation', async () => {
  writeFileSync(
    path,
    source.replace('ssh_host=bastion', 'ssh_host=bastion\nssh_local_host=0.0.0.0')
  );
  const p = await importer.previewImport(path);
  expect(p.conflicts.join(' ')).toMatch(/loopback/);
  await expect(importer.commitImport(p, p.confirmationIds)).rejects.toThrow('conflicts');
});

test('per-connection row and timeout limits from Argos 6 carry over and override [extension]', async () => {
  const file = join(home, 'limits.ini');
  writeFileSync(
    file,
    '[database.own]\ntype=sqlite\nfile=:memory:\nmax_rows=250\nquery_timeout=5000\n' +
      '[database.inherit]\ntype=sqlite\nfile=:memory:\n' +
      '[extension]\nmax_rows=17\nquery_timeout=1234\n',
    { mode: 0o600 }
  );
  const p = await importer.previewImport(file);
  expect(p.unsupported).toEqual([]);
  await importer.commitImport(p, p.confirmationIds);
  const rows = runtime.stores.config
    .entries<{ name: string; extension: { max_rows: number; query_timeout: number } }>(
      'connection:'
    )
    .map(([, row]) => row);
  const row = (name: string) => rows.find((r) => r.name === name)!;
  expect(row('own').extension).toMatchObject({ max_rows: 250, query_timeout: 5000 });
  expect(row('inherit').extension).toMatchObject({ max_rows: 17, query_timeout: 1234 });
});

test('a per-connection row limit outside 1–50000 blocks the import', async () => {
  const file = join(home, 'bad.ini');
  writeFileSync(file, '[database.own]\ntype=sqlite\nfile=:memory:\nmax_rows=999999\n', {
    mode: 0o600,
  });
  await expect(importer.previewImport(file)).rejects.toThrow('Cannot read legacy configuration');
});
