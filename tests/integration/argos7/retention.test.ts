jest.unmock('sqlite3');
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SQLiteAdapter } from '../../../src/database/adapters/sqlite.js';
import { newConnection, parseFields } from '../../../src/management/connections.js';
import { managementController } from '../../../src/management/controller.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { createManagement } from '../../../src/policy/session.js';
import { handshake, serve } from '../../../src/service/protocol.js';
import { createRouter, request } from '../../../src/service/router.js';
import { openRuntime } from '../../../src/service/runtime.js';
import type { Menu } from '../../../src/ui/menu.js';
import { interactive } from '../../../src/ui/security.js';

let home: string, id: string, origin: AbortController;
let runtime: Awaited<ReturnType<typeof openRuntime>>, service: ReturnType<typeof createDiagnostics>;
const day = 86400000;
const mb = 1024 * 1024;
const sql = 'SELECT title FROM sample';
const target = () => ({ id, revision: service.connections.get(id).revision });
const session = (name = 'viewer') => ({
  id: name,
  channel: 'local' as const,
  requestId: 'req',
  signal: new AbortController().signal,
  disconnected: origin.signal,
});
async function query(name?: string, text = sql) {
  const result = await service.tool(session(name), 'sql_query', { database: id, query: text });
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0].text);
}
const history = () => service.recording.list(target(), 'history').entries;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-ret-'));
  const file = join(home, 'test.sqlite');
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE sample(title TEXT); INSERT INTO sample VALUES ('😀'), ('private_title'), ('last')"
  );
  db.close();
  origin = new AbortController();
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
  const row = newConnection('sqlite');
  id = row.id;
  await service.connections.saveConnection(
    {
      ...row,
      ...parseFields({ type: 'sqlite', file }, {}),
      name: 'Demo',
      enabled: true,
    },
    0
  );
  await service.recording.applyRecording(id, 'full');
});
afterEach(async () => {
  jest.restoreAllMocks();
  origin.abort();
  await service.close();
  runtime.close();
  jest.useRealTimers();
  rmSync(home, { force: true, recursive: true });
});

test('results expire separately at day 7, pinned SQL and drafts at day 30 and security events at day 90', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  const rec = service.recording,
    retention = service.retention;
  const { historyDays, resultDays, auditDays, storageMB, maxRows, resultMB } = retention.limits(id);
  expect([historyDays, resultDays, auditDays, storageMB, maxRows, resultMB]).toEqual([
    30, 7, 90, 500, 1000, 5,
  ]);
  await query();
  const [{ key, at }] = history();
  rec.pin(target(), key, true);
  rec.saveDraft(target(), sql);
  const sweep = (offset: number) => retention.enforceRetention(at + offset);
  await sweep(7 * day - 1);
  expect(rec.page(target(), key, 'history', 0).rows).toHaveLength(3);
  await sweep(7 * day);
  expect(rec.page(target(), key, 'history', 0)).toMatchObject({
    available: 0,
    truncated: true,
    rowCount: 3,
    pinned: true,
    sql,
  });
  expect(JSON.stringify(runtime.stores.activity.entries())).not.toContain('private_title');
  await sweep(30 * day - 1);
  expect(rec.list(target(), 'pins').entries).toHaveLength(1);
  expect(rec.draft(target())).toBe(sql);
  await sweep(30 * day);
  expect(runtime.stores.activity.entries()).toEqual([]);
  await sweep(90 * day - 1);
  expect(runtime.stores.config.entries('audit:')).toHaveLength(2);
  await sweep(90 * day);
  expect(runtime.stores.config.entries('audit:')).toEqual([]);
});

test('row and UTF-8 byte caps stop at the first limit, including existing pins, live rows and cached copies', async () => {
  const { recording: rec, retention } = service;
  await query();
  const key = history()[0].key;
  rec.pin(target(), key, true);
  retention.configure(null, { maxRows: 2 });
  expect(rec.page(target(), key, 'history', 0)).toMatchObject({
    available: 2,
    rowCount: 3,
    truncated: true,
    pinned: true,
  });
  expect(rec.list(target(), 'live').entries).toEqual([]);
  expect((await query()).cached).toBeUndefined();
  expect((await query()).rows).toHaveLength(3);
  expect((await query()).cached).toBeUndefined();
  const bytes = Buffer.byteLength(JSON.stringify({ rows: [{ title: '😀' }], transformed: [] }));
  retention.configure(id, { resultMB: bytes / mb });
  await query();
  for (const source of ['history', 'live'] as const) {
    const first = rec.list(target(), source).entries[0];
    expect(rec.page(target(), first.key, source, 0)).toMatchObject({
      rows: [{ title: '😀' }],
      available: 1,
      rowCount: 3,
      truncated: true,
    });
  }
  retention.configure(id, { resultMB: (bytes - 1) / mb });
  expect(rec.list(target(), 'pins').entries[0]).toMatchObject({ available: 0, truncated: true });
  expect(retention.limits(id).maxRows).toBe(2);
  retention.configure(id, null);
  expect(retention.limits(id).resultMB).toBe(5);
  for (const maxRows of [NaN, 0, -1, 1.5])
    expect(() => retention.configure(null, { maxRows })).toThrow();
});

test('storage pressure prunes oldest results first and reports excess metadata without discarding audit', async () => {
  const { retention } = service;
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  const db = new DatabaseSync(join(home, 'test.sqlite'));
  db.exec('UPDATE sample SET title=hex(zeroblob(10000))');
  db.close();
  retention.configure(null, { storageMB: 0.08 });
  await query();
  jest.advanceTimersByTime(1);
  await query();
  expect(history().map(({ available }) => available)).toEqual([3, 0]);
  expect(retention.status().pressure).toBe(false);
  retention.configure(null, { storageMB: 100 / mb });
  expect(history().map(({ available }) => available)).toEqual([0, 0]);
  expect(retention.status().pressure).toBe(true);
  expect(runtime.stores.config.entries('audit:')).toHaveLength(4);
});

test('startup and running service reap expired records without opening a connection', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  service.retention.configure(id, { historyDays: 1, auditDays: 1 });
  await query();
  const probe = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  jest.setSystemTime(Date.now() + day);
  await service.close();
  service = createDiagnostics(runtime);
  expect(runtime.stores.activity.entries()).toEqual([]);
  expect(runtime.stores.config.entries('audit:')).toEqual([]);
  expect(probe).not.toHaveBeenCalled();
  await query();
  probe.mockClear();
  jest.setSystemTime(Date.now() + day);
  jest.advanceTimersByTime(60000);
  expect(runtime.stores.activity.entries()).toEqual([]);
  expect(runtime.stores.config.entries('audit:')).toEqual([]);
  expect(probe).not.toHaveBeenCalled();
});

test('activity metrics filter by session, client and connection, cursor survives deletion with identical timestamps', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  for (let i = 0; i < 52; i++) await query('alpha');
  await service.tool(session('beta'), 'sql_query', { database: id, query: sql });
  await service.tool(session('alpha'), 'sql_query', {
    database: id,
    query: 'SELECT secret_column FROM missing',
  });
  const rec = service.recording;
  const filter = { session: 'alpha', client: 'MCP', id };
  const page = rec.overview(filter);
  expect(page.metrics).toMatchObject({ total: 53, errors: 1, rows: 156, cacheHits: 51 });
  expect(page.entries).toHaveLength(50);
  expect(rec.overview({ session: 'beta' }).metrics.total).toBe(1);
  expect(rec.overview({ id: 'missing' }).entries).toEqual([]);
  expect(rec.overview({ ...filter, client: 'Other' }).entries).toEqual([]);
  runtime.stores.activity.delete('recording:' + id + ':entry:' + page.next!.key);
  const rest = rec.overview(filter, page.next!);
  expect(rest.entries).toHaveLength(3);
  expect(rest.next).toBeNull();
  expect(new Set([...page.entries, ...rest.entries].map((row) => row.key)).size).toBe(53);
  // The statement keyword and table names are shown on purpose; SQL text, columns and values never.
  expect(JSON.stringify([page, rest])).not.toMatch(/SELECT |secret_column|private_title/);
  expect(new Set([...page.entries, ...rest.entries].map((row) => row.operation))).toEqual(
    new Set(['SELECT'])
  );
});

test('Off still audits and refuses execution if audit fails, while optional history errors keep successful delivery', async () => {
  jest.spyOn(runtime.stores.activity, 'set').mockImplementationOnce(() => {
    throw Error('private_disk');
  });
  expect((await query()).rows).toHaveLength(3);
  expect(service.retention.status().writeFailed).toBe(true);
  await service.recording.applyRecording(id, 'off');
  await query();
  expect(service.recording.overview({}).entries).toEqual([]);
  expect(runtime.stores.config.entries('audit:')).toHaveLength(4);
  const probe = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  jest.spyOn(runtime.stores.config, 'set').mockImplementation(() => {
    throw Error('private_disk');
  });
  const result = await service.tool(session(), 'sql_query', { database: id, query: sql });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).not.toContain('private_disk');
  expect(result.content[0].text).toMatch(/audit unavailable/i);
  expect(probe).not.toHaveBeenCalled();
  expect(service.retention.status().auditFailed).toBe(true);
});

test('private management pages expose metrics, filter failures, review sanitized security events and confirm limits', async () => {
  await query();
  await service.tool(session(), 'sql_query', {
    database: id,
    query: 'SELECT private_column FROM missing',
  });
  const manager = createManagement(runtime, (signal) =>
    managementController(runtime, service, signal)
  );
  const { route } = createRouter(
    'owner',
    runtime.stores,
    undefined,
    manager,
    service.approvals,
    service
  );
  const path =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + home.split('\\').pop()
      : join(home, 'ret.sock');
  const server = createServer((socket) => serve(socket, 'owner', route, () => undefined));
  server.listen(path);
  await once(server, 'listening');
  const client = await handshake(createConnection(path));
  const read = (operation: string, input: unknown) =>
    request(client, 'management.read', { operation, input }) as Promise<Menu>;
  const choose = (page: Menu, label: string, value?: string) =>
    read('choose', { key: page.items.find((i) => i.label.startsWith(label))!.key, value });
  try {
    await expect(read('menu', 'audit')).rejects.toThrow();
    await interactive(client, 'setup', { mode: 'standard', idleMs: 60000 }, async () => ({}));
    const activity = await choose(await read('menu', 'home'), 'Activity');
    expect(JSON.stringify(activity)).toMatch(/2 queries/);
    const filtered = await choose(activity, 'Session', 'viewer');
    const failure = await choose(filtered, 'Failed');
    expect(JSON.stringify(failure)).toMatch(/MCP/);
    expect(JSON.stringify(failure)).toMatch(/Full/);
    expect(JSON.stringify(failure)).toMatch(/Demo/);
    const audit = await choose(await read('menu', 'home'), 'Security audit');
    expect(JSON.stringify(audit)).toMatch(/execution/);
    expect(JSON.stringify(audit)).toMatch(/uncertain/);
    expect(JSON.stringify([activity, filtered, failure, audit])).not.toMatch(
      /private_|SELECT|missing/
    );
    const retention = await choose(await read('menu', 'activity'), 'Retention');
    const options = await choose(retention, 'Global');
    const change = await choose(options, 'Max rows', '1');
    const save = change.items.find((item) => item.confirm)!;
    expect(service.retention.limits(id).maxRows).toBe(1000);
    await interactive(client, 'apply', { key: save.key }, async () => ({}));
    expect(service.retention.limits(id).maxRows).toBe(1);
    expect(history().find((row) => row.status === 'ok')).toMatchObject({
      available: 1,
      truncated: true,
    });
    const fresh = await read('menu', 'activity');
    expect(fresh.guarded).toBe(true);
    await service.recording.applyRecording(id, 'off');
    expect(await request(client, 'management.status', null)).toMatchObject({ staleMenu: true });
  } finally {
    client.close();
    manager.close();
    server.close();
    await once(server, 'close');
  }
});

test('increasing limits does not revive expired data before the next cleanup tick', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  service.retention.configure(id, { historyDays: 1, auditDays: 1 });
  await query();
  service.recording.saveDraft(target(), sql);
  jest.setSystemTime(Date.now() + day);
  service.retention.configure(id, null);
  expect(history()).toEqual([]);
  expect(service.recording.draft(target())).toBeNull();
  expect(runtime.stores.config.entries('audit:')).toEqual([]);
});

test('remaining pressure stops growth, resets after purge, and keeps independent audit', async () => {
  await query();
  service.retention.configure(null, { storageMB: 32 / mb });
  expect(service.retention.status().pressure).toBe(true);
  const bytes = service.retention.status().bytes;
  await query();
  expect(service.retention.status().bytes).toBe(bytes);
  expect(runtime.stores.config.entries('audit:')).toHaveLength(4);
  await service.recording.applyRecording(id, 'off');
  expect(service.retention.status()).toMatchObject({ bytes: 0, pressure: false });
});

test('revocation fences activity and audit pages, including expired detail links, without keeping SQL in the menu', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  await query();
  const controller = managementController(runtime, service, origin.signal);
  const guards: AbortSignal[] = [];
  const read = (operation: string, input: unknown) =>
    controller.read(operation, input, origin.signal, (guard) =>
      guards.push(guard)
    ) as Promise<Menu>;
  const page = await read('menu', 'activity');
  expect(JSON.stringify(page)).not.toContain('private_title');
  expect(guards.some((guard) => guard.aborted)).toBe(false);
  await service.recording.applyRecording(id, 'off');
  expect(guards.some((guard) => guard.aborted)).toBe(true);
  const events = await read('menu', 'audit');
  const key = events.items.find((item) => item.label.startsWith('execution'))!.key;
  jest.setSystemTime(Date.now() + 90 * day);
  const detail = await read('choose', { key });
  expect(JSON.stringify(detail)).not.toContain('viewer');
});

test('a failed cleanup rolls back the limits and all pruned records and reports a sanitized warning', async () => {
  await query();
  const revision = service.connections.revision();
  jest.spyOn(runtime.stores.activity, 'set').mockImplementationOnce(() => {
    throw Error('private_disk');
  });
  expect(() => service.retention.configure(id, { maxRows: 1 })).toThrow(
    /^Activity cleanup failed$/
  );
  expect(service.retention.status().cleanupFailed).toBe(true);
  expect(service.connections.revision()).toBe(revision);
  expect(service.retention.limits(id).maxRows).toBe(1000);
  expect(history()[0].available).toBe(3);
  expect(service.retention.status().cleanupFailed).toBe(false);
});

test('audit cursor remains ordered after deletion and only approved fields reach the page', async () => {
  const { config } = runtime.stores;
  const controller = managementController(runtime, service, origin.signal);
  const read = (operation: string, input: unknown) =>
    controller.read(operation, input, origin.signal) as Promise<Menu>;
  const at = new Date().toISOString();
  const key = (n: number) => 'audit:' + at + ':' + String(n).padStart(3, '0');
  config.transaction(() => {
    for (let i = 0; i < 53; i++)
      config.set(key(i), {
        at,
        action: 'execution',
        decision: 'completed',
        session: 'session-' + i,
        request: 'request-' + i,
        sql: 'private_sql',
        parameters: ['private_parameter'],
        rows: ['private_result'],
      });
    config.set(key(54), { at, action: '\u001b[0mprivate_sql', decision: 'completed' });
  });
  const first = await read('menu', 'audit');
  expect(first.items.filter((item) => item.label.startsWith('execution'))).toHaveLength(50);
  config.delete(key(3));
  const next = await read('choose', {
    key: first.items.find((item) => item.label === 'Older events')!.key,
  });
  const older = next.items.filter((item) => item.label.startsWith('execution'));
  expect(older).toHaveLength(3);
  const detail = await read('choose', { key: older[0].key });
  expect(JSON.stringify(detail)).toContain('session-2');
  expect(JSON.stringify([first, next, detail])).not.toContain('private_');
});

test('completion audit failure reports an uncertain outcome without replay or driver detail', async () => {
  const { config } = runtime.stores;
  const save = config.set.bind(config);
  const probe = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  jest.spyOn(config, 'set').mockImplementation((key, value) => {
    if (key.startsWith('audit:') && (value as { decision: string }).decision === 'completed')
      throw Error('private_disk');
    save(key, value);
  });
  const result = await service.tool(session(), 'sql_query', { database: id, query: sql });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toMatch(/audit unavailable.*outcome unknown.*do not retry/i);
  expect(JSON.stringify(result)).not.toMatch(/private_|SELECT/);
  expect(probe).toHaveBeenCalledTimes(1);
  expect(config.entries('audit:').map(([, value]) => value)).toContainEqual(
    expect.objectContaining({ decision: 'uncertain' })
  );
});

// Simulate crossing a deadline while SQLite acquires its write lock. Keep the
// transaction and all reads/writes real, advancing just the injected clock.
function crossDeadlineOnBegin(at: number) {
  const { stores } = runtime;
  const transaction = stores.transaction.bind(stores);
  jest.setSystemTime(at - 1);
  jest.spyOn(stores, 'transaction').mockImplementationOnce(<T>(run: () => T) =>
    transaction(() => {
      jest.setSystemTime(at);
      return run();
    })
  );
}

test('the configuration transaction applies one cutoff to history, drafts and audit even across a deadline', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  service.retention.configure(id, { historyDays: 1, auditDays: 1 });
  await query();
  service.recording.saveDraft(target(), sql);
  const [{ at }] = history();
  crossDeadlineOnBegin(at + day);
  service.retention.configure(id, null);
  expect(history()).toEqual([]);
  expect(service.recording.draft(target())).toBeNull();
  expect(runtime.stores.config.entries('audit:')).toEqual([]);
});

test('pinning across a history deadline refuses the expired record and commits cleanup', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  service.retention.configure(id, { historyDays: 1 });
  await query();
  const [{ key, at }] = history();
  crossDeadlineOnBegin(at + day);
  expect(() => service.recording.pin(target(), key, true)).toThrow('Recording unavailable');
  expect(runtime.stores.activity.entries()).toEqual([]);
  expect(service.retention.status().cleanupFailed).toBe(false);
});

test('pinning across a result deadline keeps only the still-valid summary', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  await query();
  const [{ key, at }] = history();
  crossDeadlineOnBegin(at + 7 * day);
  service.recording.pin(target(), key, true);
  expect(JSON.stringify(runtime.stores.activity.entries())).not.toContain('private_title');
  expect(service.recording.list(target(), 'pins').entries[0]).toMatchObject({
    key,
    available: 0,
    truncated: true,
  });
});
