jest.unmock('sqlite3');
import type * as dns from 'node:dns/promises';
import { MySQLAdapter } from '../../../src/database/adapters/mysql.js';
import { EnhancedSSHTunnelManager } from '../../../src/classes/EnhancedSSHTunnelManager.js';
import { randomBytes } from 'node:crypto';
import { PostgreSQLAdapter } from '../../../src/database/adapters/postgresql.js';
import { doctor } from '../../../src/cli/doctor.js';
import { createRouter } from '../../../src/service/router.js';
import { existsSync, mkdtempSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRuntime } from '../../../src/service/runtime.js';
import { createDiagnostics, installationChecks } from '../../../src/management/diagnostics.js';
import { quickControls } from '../../../src/ui/diagnostics.js';
import { newConnection } from '../../../src/management/connections.js';
import { SQLiteAdapter } from '../../../src/database/adapters/sqlite.js';
import { resolveCommand } from '../../../src/cli/commands.js';

let home: string,
  runtime: Awaited<ReturnType<typeof openRuntime>>,
  d: ReturnType<typeof createDiagnostics>;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-check-'));
  runtime = await openRuntime(home);
  d = createDiagnostics(runtime);
});
afterEach(async () => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  await d.close();
  runtime.close();
  rmSync(home, { recursive: true, force: true });
});
async function save(file = ':memory:') {
  const row = newConnection('sqlite');
  row.name = 'test';
  row.config.file = file;
  row.groupId = d.connections.createGroup('Project', 0);
  await d.connections.saveConnection(row, 1);
  return row;
}
test('offline save, group test on disabled record and no idle probes', async () => {
  const probes = jest.spyOn(SQLiteAdapter.prototype, 'connect');
  const row = await save();
  expect(probes).not.toHaveBeenCalled();
  expect(await d.connections.bulk(d.connections.reviewGroup(row.groupId!, 'test'))).toEqual([
    { id: row.id, ok: true },
  ]);
  const probesAfterTest = probes.mock.calls.length;
  expect(probesAfterTest).toBe(1);
  expect(d.last(row.id)).toMatchObject({
    enabled: false,
    observedAt: expect.any(String),
    ok: true,
  });
  expect(d.connections.revision()).toBe(2);
  jest.useFakeTimers();
  jest.advanceTimersByTime(86400000);
  const probesAfterIdle = probes.mock.calls.length;
  expect(probesAfterIdle).toBe(probesAfterTest);
});
test('unavailable privileges, writable warning, enforced refusal and sanitized errors', async () => {
  const row = await save();
  const probe = jest
    .spyOn(SQLiteAdapter.prototype, 'probePrivileges')
    .mockRejectedValueOnce(Error('canary'))
    .mockResolvedValue({
      canWrite: true,
      principal: 'canary',
      reasons: ['canary'],
      notes: [],
      checkedAt: '',
    });
  expect(await d.diagnose(row.id)).toContainEqual({ stage: 'privileges', status: 'unavailable' });
  expect(await d.diagnose(row.id)).toContainEqual({ stage: 'privileges', status: 'warning' });
  expect(JSON.stringify(d.last(row.id))).not.toContain('canary');
  row.config.require_readonly_role = true;
  await d.connections.saveConnection(row, 2);
  expect(d.last(row.id).observedAt).toBeUndefined();
  expect(await d.diagnose(row.id)).toContainEqual({ stage: 'privileges', status: 'failed' });
  expect(d.last(row.id).ok).toBe(false);
  expect(probe).toHaveBeenCalledTimes(3);
});
test('controls check revision, isolate caches, keep unreachable visible and never create files', async () => {
  const file = join(home, 'canary.db');
  const row = await save(file);
  const ui = quickControls(d);
  await ui.dispatch({ kind: 'enable', id: row.id, revision: 2 });
  await expect(ui.dispatch({ kind: 'disable', id: row.id, revision: 2 })).rejects.toThrow();
  const result = await ui.dispatch({ kind: 'test', id: row.id, revision: 3 });
  expect(result).toMatchObject({ ok: false, enabled: true });
  expect(JSON.stringify(result)).not.toContain('canary');
  expect(existsSync(file)).toBe(false);
  expect(d.connections.discover()).toHaveLength(1);
  runtime.stores.cache.set('connection:' + row.id + ':schema', 1);
  runtime.stores.cache.set('connection:other:schema', 2);
  await ui.dispatch({ kind: 'clear-cache', id: row.id, revision: 3 });
  expect(runtime.stores.cache.entries()).toEqual([['connection:other:schema', 2]]);
  await ui.dispatch({ kind: 'disable', id: row.id, revision: 3 });
  expect(d.connections.discover()).toEqual([]);
});
test('doctor verifies local state without opening connections', async () => {
  expect(resolveCommand(['doctor']).kind).toBe('doctor');
  expect(installationChecks(runtime, home)).toEqual({
    storage: 'passed',
    permissions: 'passed',
    vault: 'unavailable',
  });
  if (process.platform !== 'win32') {
    chmodSync(join(home, 'argos.db'), 0o644);
    expect(installationChecks(runtime, home).permissions).toBe('failed');
  }
});
test('writable diagnostics do not create missing files', async () => {
  const file = join(home, 'missing.db');
  const row = await save(file);
  row.config.select_only = false;
  row.policyId = 'legacy';
  await d.connections.saveConnection(row, 2);
  expect(await d.diagnose(row.id)).toContainEqual({ stage: 'database', status: 'failed' });
  expect(existsSync(file)).toBe(false);
});
test('a concurrent edit fences the diagnostic before opening', async () => {
  const row = await save();
  const open = jest.spyOn(SQLiteAdapter.prototype, 'connect');
  const pending = d.diagnose(row.id);
  await d.connections.saveConnection({ ...row, name: 'new' }, 2);
  await expect(pending).rejects.toThrow(/revision/);
  expect(open).not.toHaveBeenCalled();
  expect(d.last(row.id)).toEqual({ enabled: false });
});
test('only structured driver codes identify a failure stage', async () => {
  runtime.providers.vault.initialize(randomBytes(32));
  const row = newConnection('postgresql');
  row.name = 'network';
  row.credentials.database = await d.references.createCredential(
    'db',
    'database',
    { provider: 'vault', value: 'canary' },
    0
  );
  Object.assign(row.config, { host: 'localhost', database: 'app', username: 'reader' });
  await d.connections.saveConnection(row, 1);
  jest
    .spyOn(PostgreSQLAdapter.prototype, 'connect')
    .mockRejectedValueOnce(Error('canary', { cause: { code: '28P01' } }))
    .mockRejectedValueOnce(Error('canary authentication TLS'));
  expect(await d.diagnose(row.id)).toEqual(
    expect.arrayContaining([
      { stage: 'dns', status: 'passed' },
      { stage: 'authentication', status: 'failed' },
      { stage: 'tls', status: 'unavailable' },
    ])
  );
  expect(JSON.stringify(d.last(row.id))).not.toContain('canary');
  expect(await d.diagnose(row.id)).toContainEqual({ stage: 'database', status: 'failed' });
  expect(JSON.stringify(d.last(row.id))).not.toContain('canary');
});
test('doctor is read-only and rejects arguments over IPC', async () => {
  const missing = join(home, 'missing');
  expect(await doctor(missing)).toMatchObject({ service: 'failed', storage: 'unavailable' });
  expect(existsSync(missing)).toBe(false);
  const { route } = createRouter('test', runtime.stores, () => installationChecks(runtime, home));
  const session = {
    id: 'a',
    channel: 'local' as const,
    requestId: 'b',
    signal: new AbortController().signal,
  };
  await expect(route(session, 'doctor', null)).resolves.toMatchObject({ storage: 'passed' });
  await expect(route(session, 'doctor', { id: 'a' })).rejects.toThrow();
  await expect(route(session, 'diagnose', null)).rejects.toThrow();
});
test('quick disable still revokes a connection after reference loss', async () => {
  const row = await save();
  const ui = quickControls(d);
  await ui.dispatch({ kind: 'enable', id: row.id, revision: 2 });
  const signal = d.watch(row.id, 3);
  runtime.stores.config.delete('group:' + row.groupId);
  await ui.dispatch({ kind: 'disable', id: row.id, revision: 3 });
  expect(signal.aborted).toBe(true);
  expect(d.connections.discover()).toEqual([]);
  await expect(ui.dispatch({ kind: 'enable', id: row.id, revision: 4 })).rejects.toThrow();
});
test.each(['mysql', 'mariadb'])('Azure %s password TLS follows the driver host', async (engine) => {
  runtime.providers.vault.initialize(randomBytes(32));
  const row = newConnection('mysql');
  row.name = 'network';
  row.credentials.database = await d.references.createCredential(
    'db',
    'database',
    { provider: 'vault', value: 'canary' },
    0
  );
  Object.assign(row.config, {
    host: 'app.' + engine + '.database.azure.com',
    database: 'app',
    username: 'reader',
    ssl: false,
  });
  await d.connections.saveConnection(row, 1);
  jest
    .spyOn(jest.requireActual<typeof dns>('node:dns/promises'), 'lookup')
    .mockResolvedValue({ address: '127.0.0.1', family: 4 });
  jest.spyOn(MySQLAdapter.prototype, 'connect').mockResolvedValue({} as never);
  jest.spyOn(MySQLAdapter.prototype, 'disconnect').mockResolvedValue();
  jest.spyOn(MySQLAdapter.prototype, 'probePrivileges').mockRejectedValue(Error('unavailable'));
  jest.spyOn(MySQLAdapter.prototype, 'executeQuery').mockResolvedValue({ rows: [] } as never);
  expect(await d.diagnose(row.id)).toContainEqual({ stage: 'tls', status: 'passed' });
  row.credentials.ssh = await d.references.createCredential(
    'jump',
    'ssh',
    { provider: 'vault', value: { ssh_password: 'canary' } },
    2
  );
  Object.assign(row.config, { ssh_host: 'localhost', ssh_username: 'operator' });
  await d.connections.saveConnection(row, 3);
  jest
    .spyOn(EnhancedSSHTunnelManager.prototype, 'createTunnel')
    .mockResolvedValue({ localHost: '127.0.0.1', localPort: 12345 } as never);
  const checks = await d.diagnose(row.id);
  expect(checks).toContainEqual({ stage: 'ssh', status: 'passed' });
  expect(checks).toContainEqual({ stage: 'database', status: 'passed' });
  expect(checks.map((c) => c.stage)).not.toContain('tls');
});
