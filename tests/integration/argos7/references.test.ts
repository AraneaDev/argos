import { AdapterFactory } from '../../../src/database/adapters/index.js';
import { createImporter } from '../../../src/migration/import.js';
import { writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createManagedRuntime, openRuntime } from '../../../src/service/runtime.js';
import { newConnection } from '../../../src/management/connections.js';
import { referenceForm } from '../../../src/ui/references.js';

let home: string,
  runtime: Awaited<ReturnType<typeof openRuntime>>,
  service: ReturnType<typeof createManagedRuntime>;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-references-'));
  runtime = await openRuntime(home);
  runtime.providers.vault.initialize(randomBytes(32));
  service = createManagedRuntime(runtime, async () => false);
});
afterEach(async () => {
  await service.close();
  jest.restoreAllMocks();
  runtime.close();
  rmSync(home, { recursive: true, force: true });
});

async function fixture() {
  const { connections, references } = service;
  const credential = await references.createCredential('Jump', 'ssh', { provider: 'ssh-agent' }, 0);
  const profile = {
    name: 'Bastion',
    settings: { ssh_host: 'jump', ssh_username: 'operator' },
    credential,
  };
  const key = references.createProfile(profile, 1);
  for (const id of ['alpha', 'beta', 'gamma']) {
    const row = newConnection('postgresql');
    Object.assign(row, { id, name: id, enabled: true });
    Object.assign(row.config, { host: 'db', database: 'app', username: 'reader' });
    if (id !== 'gamma') row.sshProfileId = key;
    await connections.saveConnection(row, connections.revision());
  }
  return { profile, key, credential };
}

test('two connections share a bastion, stale confirmation cannot rotate or delete it', async () => {
  const { key, profile, credential } = await fixture();
  const { references, connections } = service;
  const form = referenceForm(references);
  const review = form.review(key, { ...profile, name: 'New' });
  expect(review.connections.map((r) => r.id).sort()).toEqual(['alpha', 'beta']);
  await expect(references.remove(key, 5)).rejects.toThrow(/in use/);
  await expect(references.remove(credential.id, 5)).rejects.toThrow(/in use/);
  connections.createGroup('other', 5);
  await expect(form.confirm(review.token)).rejects.toThrow(/revision/);
  const invalidatedIds = await references.replaceReference(key, 6, { ...profile, name: 'New' });
  expect(invalidatedIds.sort()).toEqual(['alpha', 'beta']);
  expect(['alpha', 'beta', 'gamma'].map((id) => connections.get(id).revision)).toEqual([7, 7, 5]);
});

test('rotation aborts a pending batch synchronously and rejects stale dispatch', async () => {
  const { credential } = await fixture();
  const { connections, references } = service;
  const pending = service.watch('alpha', connections.get('alpha').revision);
  const execute = jest.fn();
  const independent = service.watch('gamma', 5);
  const next = await references.createCredential(
    'Jump 2',
    'ssh',
    { provider: 'environment', name: 'ARGOS_NO_VALUE' },
    5
  );
  const change = references.replaceReference(credential.id, 6, next);
  expect(pending.aborted).toBe(true);
  expect(independent.aborted).toBe(false);
  if (!pending.aborted) execute();
  expect(execute).not.toHaveBeenCalled();
  await expect(service.acquire('alpha', 3)).rejects.toThrow(/revision/);
  expect((await change).sort()).toEqual(['alpha', 'beta']);
  await expect(references.resolve(connections.get('alpha'))).rejects.toThrow(/unavailable/);
});

test('trusted entry stages, rotates and revokes vault material without showing it in review or configuration', async () => {
  const { connections, references } = service;
  const form = referenceForm(references);
  const database = await form.createCredential(
    'db',
    'database',
    { provider: 'vault', value: 'canary-one' },
    0
  );
  const ssh = await form.createCredential(
    'jump',
    'ssh',
    { provider: 'vault', value: { ssh_password: 'canary-two' } },
    1
  );
  const row = newConnection('mysql');
  row.name = 'db';
  row.credentials = { database, ssh };
  Object.assign(row.config, {
    host: 'db',
    database: 'app',
    username: 'reader',
    ssh_host: 'jump',
    ssh_username: 'login',
  });
  await connections.saveConnection(row, 2);
  expect(await references.resolve(connections.get(row.id))).toMatchObject({
    password: 'canary-one',
    ssh_password: 'canary-two',
  });
  const replacement = await form.createCredential(
    'new',
    'database',
    { provider: 'vault', value: 'canary-three' },
    3
  );
  const review = form.review(database.id, replacement);
  expect(
    JSON.stringify([
      form.view(),
      review,
      runtime.stores.config.entries(),
      runtime.stores.cache.entries(),
    ])
  ).not.toContain('canary');
  expect(await form.confirm(review.token)).toEqual([row.id]);
  await expect(form.confirm(review.token)).rejects.toThrow();
  await form.confirm(form.review(database.id).token);
  await expect(runtime.providers.resolveSecret(database)).rejects.toThrow();
  expect((await references.resolve(connections.get(row.id))).password).toBe('canary-three');
  runtime.providers.vault.lock();
  await expect(references.resolve(connections.get(row.id))).rejects.toThrow();
});

test('stale staging removes only its owned entry', async () => {
  const stage = runtime.providers.stage;
  jest.spyOn(runtime.providers, 'stage').mockImplementationOnce(async (...args) => {
    const ref = await stage(...args);
    service.connections.createGroup('other', 0);
    return ref;
  });
  await expect(
    service.references.createCredential('db', 'database', { provider: 'vault', value: 'canary' }, 0)
  ).rejects.toThrow(/revision/);
  expect(runtime.stores.config.entries('migration:pending:')).toEqual([]);
  expect(runtime.stores.config.entries('owner:')).toEqual([]);
  expect(service.references.catalog().credentials).toEqual([]);
});

test('agent socket reaches ssh2 and stays out of stored metadata', async () => {
  await fixture();
  const { connections, references } = service;
  const row = connections.get('alpha');
  row.credentials.database = await references.createCredential(
    'reader',
    'database',
    { provider: 'vault', value: 'canary' },
    5
  );
  await connections.saveConnection(row, 6);
  const resolve = runtime.providers.resolveSecret;
  jest
    .spyOn(runtime.providers, 'resolveSecret')
    .mockImplementation((ref) =>
      ref.provider === 'ssh-agent' ? Promise.resolve(Buffer.from('/agent-socket')) : resolve(ref)
    );
  const { connectionManager, sshTunnelManager } = await service.acquire('alpha', 7);
  const tunnel = jest.spyOn(sshTunnelManager, 'createTunnel').mockRejectedValue(Error('stop'));
  await expect(connectionManager.createConnection('alpha', row.config)).rejects.toThrow(
    /connection failed/i
  );
  const options = await sshTunnelManager['buildSSHConnectOptions'](
    tunnel.mock.calls[0][1].sshConfig
  );
  expect(options.agent).toBe('/agent-socket');
  expect(options.agentForward).toBeFalsy();
  expect(
    JSON.stringify([connectionManager.getDatabaseConfig('alpha'), references.catalog()])
  ).not.toMatch(/canary|agent-socket/);
});

test('imported limits, credentials and inline SSH survive activation', async () => {
  const path = join(home, 'legacy.ini');
  writeFileSync(
    path,
    `[database.app]
type=postgresql
username=reader
host=db
database=app
password=canary
ssh_host=jump
ssh_username=login
ssh_password=canary-two
[security]
max_joins=1
[extension]
query_timeout=5000
max_rows=17
max_batch_size=1`,
    { mode: 0o600 }
  );
  const importer = createImporter(runtime, 'vault', home);
  const review = await importer.previewImport(path);
  await importer.commitImport(review, review.confirmationIds);
  const { connections, references } = service;
  const [row] = connections.list();
  expect(await references.resolve(row)).toMatchObject({
    password: 'canary',
    ssh_password: 'canary-two',
    query_timeout: 5000,
    max_rows: 17,
  });
  await connections.saveConnection({ ...row, enabled: true }, 1);
  const { securityManager, connectionManager } = await service.acquire(row.id, 2);
  expect(
    securityManager.validateSelectOnlyQuery(
      'SELECT * FROM a JOIN b ON a.id=b.id JOIN c ON b.id=c.id'
    ).allowed
  ).toBe(false);
  await expect(
    connectionManager.executeBatch(row.id, [{ query: 'SELECT 1' }, { query: 'SELECT 2' }])
  ).rejects.toThrow(/batch size/i);
});

test('rotation fences active batches before statement two and drains the old pool', async () => {
  const { connections, references } = service;
  const row = newConnection('postgresql');
  row.name = 'db';
  row.enabled = true;
  const database = await references.createCredential(
    'db',
    'database',
    { provider: 'vault', value: 'one' },
    0
  );
  const next = await references.createCredential(
    'new',
    'database',
    { provider: 'vault', value: 'two' },
    1
  );
  row.credentials = { database };
  Object.assign(row.config, { host: 'db', database: 'app', username: 'reader' });
  await connections.saveConnection(row, 2);
  const { connectionManager } = await service.acquire(row.id, 3);
  const executeQuery = jest.fn(async () => {
    await references.replaceReference(database.id, 3, next);
    return { rows: [] };
  });
  const destroyPool = jest.fn(async () => undefined);
  jest.spyOn(AdapterFactory, 'createAdapter').mockReturnValue({
    connect: async () => ({}),
    probePrivileges: async () => ({ error: 'unknown' }),
    disconnect: async () => undefined,
    executeQuery,
    destroyPool,
  } as unknown as ReturnType<typeof AdapterFactory.createAdapter>);
  await expect(
    connectionManager.executeBatch(row.id, [{ query: 'SELECT 1' }, { query: 'SELECT 2' }])
  ).rejects.toThrow(/revision/);
  expect(executeQuery).toHaveBeenCalledTimes(1);
  await expect(connectionManager.getConnection(row.id)).rejects.toThrow(/revision/);
  expect((await service.acquire(row.id, 4)).connectionManager).not.toBe(connectionManager);
  await service.close();
  expect(destroyPool).toHaveBeenCalledTimes(1);
});

test('concurrent managed opens share one pool and stale opens never publish', async () => {
  const { connections } = service;
  const row = newConnection('sqlite');
  row.name = 'local';
  row.enabled = true;
  row.config.file = ':memory:';
  await connections.saveConnection(row, 0);
  const { connectionManager } = await service.acquire(row.id, 1);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const connect = jest.fn(async () => {
    await wait;
    return {};
  });
  const destroyPool = jest.fn(async () => undefined);
  jest.spyOn(AdapterFactory, 'createAdapter').mockReturnValue({
    connect,
    disconnect: async () => undefined,
    destroyPool,
  } as unknown as ReturnType<typeof AdapterFactory.createAdapter>);
  const opens = Promise.allSettled([
    connectionManager.getConnection(row.id),
    connectionManager.getConnection(row.id),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  await connections.saveConnection({ ...row, enabled: false }, 1);
  release();
  expect((await opens).map((r) => r.status)).toEqual(['rejected', 'rejected']);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(destroyPool).toHaveBeenCalledTimes(1);
  expect(connectionManager.getAdapter(row.id)).toBeUndefined();
});

test('shutdown waits for a blocked managed opening and its disposal', async () => {
  const row = newConnection('sqlite');
  row.name = 'blocked';
  row.enabled = true;
  row.config.file = ':memory:';
  await service.connections.saveConnection(row, 0);
  const { connectionManager } = await service.acquire(row.id, 1);
  const events: string[] = [];
  let start!: () => void, release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.spyOn(AdapterFactory, 'createAdapter').mockReturnValue({
    connect: async () => {
      start();
      await blocked;
      return {};
    },
    disconnect: async () => events.push('disconnect'),
    destroyPool: async () => events.push('destroy'),
  } as unknown as ReturnType<typeof AdapterFactory.createAdapter>);
  const opening = expect(connectionManager.getConnection(row.id)).rejects.toThrow(/revision/);
  await started;
  const shutdown = service.close().then(() => events.push('closed'));
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await Promise.all([opening, shutdown]);
  expect(events).toEqual(['disconnect', 'destroy', 'closed']);
});
test('inline and shared SSH settings must bind to loopback', async () => {
  const { references, connections } = service;
  const credential = await references.createCredential('Jump', 'ssh', { provider: 'ssh-agent' }, 0);
  const settings = { ssh_host: 'jump', ssh_username: 'operator', ssh_local_host: '::' };
  expect(() => references.createProfile({ name: 'Unsafe', settings, credential }, 1)).toThrow(
    /loopback/
  );
  const row = newConnection('postgresql');
  row.name = 'unsafe';
  row.credentials = { ssh: credential };
  Object.assign(row.config, { host: 'db', database: 'app', username: 'reader', ...settings });
  await expect(connections.saveConnection(row, 1)).rejects.toThrow(/loopback/);
});
