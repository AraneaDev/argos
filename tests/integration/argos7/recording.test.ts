jest.unmock('sqlite3');
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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

let home: string, file: string, id: string, origin: AbortController;
let runtime: Awaited<ReturnType<typeof openRuntime>>, service: ReturnType<typeof createDiagnostics>;
const pinnedCanary = 'pinned_visible_text';
const sql = "SELECT title AS marker_alias, password FROM sample WHERE ? != 'private_literal'";
const target = () => ({ id, revision: service.connections.get(id).revision });
/** The stored history of the test connection, newest first. */
const history = () => service.recording.overview({ id }).entries;
const session = () => ({
  id: 'socket',
  channel: 'local' as const,
  requestId: 'req',
  signal: new AbortController().signal,
  disconnected: origin.signal,
});
async function query() {
  const result = await service.tool(session(), 'sql_query', {
    database: id,
    query: sql,
    params: ['private_bind'],
  });
  expect(result.isError).toBeFalsy();
  expect(JSON.stringify(result)).not.toContain('private_password');
  return JSON.parse(result.content[0].text);
}
async function restart() {
  origin = new AbortController();
  await service.close();
  runtime.close();
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
}
async function findDurableCopies(value: string) {
  return readdirSync(home, { recursive: true, withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes(value)
    )
    .map((entry) => entry.name);
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-rec-'));
  file = home + '.sqlite';
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE sample(title TEXT, password TEXT); INSERT INTO sample VALUES ('" +
      pinnedCanary +
      "','private_password')"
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
      allowReveal: true,
    },
    0
  );
});
afterEach(async () => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  origin.abort();
  await service.close();
  runtime.close();
  rmSync(home, { force: true, recursive: true });
  rmSync(file, { force: true });
});

test.each([
  ['off', false, false, false, false],
  ['metadata', true, false, false, false],
  ['sql', true, true, false, false],
  ['full', true, true, true, true],
  ['ephemeral', false, false, false, false],
] as const)(
  '%s limits history, statements, results, cache and restart without limiting delivery',
  async (level, persist, text, rows, cache) => {
    const rec = service.recording;
    expect(rec.level(id)).toBe('sql');
    await rec.applyRecording(id, level);
    expect((await query()).rows[0].marker_alias).toBe(pinnedCanary);
    expect(!!(await query()).cached).toBe(cache);
    const entries = history();
    expect(entries).toHaveLength(persist ? 2 : 0);
    if (persist) {
      expect(entries[0]).toMatchObject({
        status: 'ok',
        rowCount: 1,
        elapsedMs: expect.any(Number),
      });
      const page = rec.page(target(), entries[0].key, 0);
      expect(page.sql?.includes('marker_alias') ?? false).toBe(text);
      expect(page.rows?.[0]?.marker_alias).toBe(rows ? pinnedCanary : undefined);
      expect(JSON.stringify(page)).not.toContain('private_');
    }
    expect(await findDurableCopies('private_')).toEqual([]);
    expect(!!(await findDurableCopies('marker_alias')).length).toBe(persist && text);
    expect(!!(await findDurableCopies(pinnedCanary)).length).toBe(cache);
    expect(runtime.stores.config.entries('audit:').length).toBeGreaterThan(0);
    expect(JSON.stringify(runtime.stores.config.entries('audit:'))).not.toMatch(
      /SELECT|marker_alias|private_/
    );
    origin.abort();
    await restart();
    expect(service.recording.level(id)).toBe(level);
    expect(history()).toHaveLength(persist ? 2 : 0);
    if (persist)
      expect(service.recording.page(target(), entries[0].key, 0).rows?.[0]?.marker_alias).toBe(
        rows ? pinnedCanary : undefined
      );
    expect((await query()).cached).toBeUndefined();
  }
);

test('global changes respect overrides and switching to Ephemeral securely removes every stored copy', async () => {
  const rec = service.recording;
  await rec.applyRecording(null, 'full');
  await query();
  const key = history()[0].key;
  runtime.stores.backup(join(home, 'backup'));
  expect(await findDurableCopies(pinnedCanary)).toEqual(['activity.db']);
  runtime.stores.cache.set('connection:' + id + ':results', pinnedCanary);
  const old = target();
  await rec.applyRecording(null, 'ephemeral');
  expect(() => rec.page(old, key, 0)).toThrow();
  expect(history()).toEqual([]);
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
  expect(await findDurableCopies('marker_alias')).toEqual([]);
  await rec.applyRecording(id, 'sql');
  await query();
  await rec.applyRecording(null, 'off');
  expect(rec.level(id)).toBe('sql');
  expect(history()).toHaveLength(1);
  await rec.applyRecording(id, null);
  await restart();
  expect(service.recording.level(id)).toBe('off');
  expect(await findDurableCopies('marker_alias')).toEqual([]);
});

test('a late driver cannot write history or refill a cache after tighter policy', async () => {
  await service.recording.applyRecording(id, 'full');
  const driver = jest
    .spyOn(SQLiteAdapter.prototype, 'executeQuery')
    .mockImplementationOnce(async () => {
      await service.recording.applyRecording(id, 'off');
      return {
        rows: [{ title: pinnedCanary }],
        fields: ['title'],
        truncated: false,
        rowCount: 1,
        execution_time_ms: 1,
      };
    });
  const result = await service.tool(session(), 'sql_query', {
    database: id,
    query: 'SELECT title FROM sample',
  });
  driver.mockRestore();
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).not.toContain(pinnedCanary);
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
  await service.recording.applyRecording(id, 'full');
  expect(history()).toEqual([]);
  expect((await query()).cached).toBeUndefined();
});

test('editing redaction, disabling and removing a target fences earlier records, including after recovery', async () => {
  const rec = service.recording;
  await rec.applyRecording(id, 'full');
  await query();
  const stale = target();
  const key = history()[0].key;
  const previous = runtime.stores.activity.entries();
  await service.connections.saveConnection(
    { ...service.connections.get(id), redactionId: 'strict' },
    service.connections.revision()
  );
  expect(() => rec.page(stale, key, 0)).toThrow();
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
  for (const [k, v] of previous) runtime.stores.activity.set(k, v);
  expect(history()).toEqual([]);
  await restart();
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
  await query();
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
  service.connections.setEnabled(id, false, service.connections.revision());
  expect(await findDurableCopies('marker_alias')).toEqual([]);
  for (const [k, v] of previous) runtime.stores.activity.set(k, v);
  runtime.stores.config.delete('connection:' + id);
  await restart();
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
});

test('only authenticated management changes recording, and nothing inspects, pins or reveals a query', async () => {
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
      : join(home, 'record.sock');
  let revoke = false;
  const server = createServer((socket) =>
    serve(
      socket,
      'owner',
      async (session, op, input) => {
        const value = await route(session, op, input);
        if (revoke && op === 'management.read') {
          revoke = false;
          await service.recording.applyRecording(id, 'off');
        }
        return value;
      },
      () => undefined
    )
  );
  server.listen(path);
  await once(server, 'listening');
  const viewer = await handshake(createConnection(path));
  const agent = await handshake(createConnection(path));
  const auth = async () => ({ password: 'local-viewer-password' });
  const read = (operation: string, input: unknown) =>
    request(viewer, 'management.read', { operation, input });
  try {
    await expect(read('menu', 'home')).rejects.toThrow();
    await interactive(viewer, 'setup', { mode: 'protected', idleMs: 60000 }, async () => ({
      newPassword: 'local-viewer-password',
    }));
    const homePage = (await read('menu', 'home')) as Menu;
    const choose = (page: Menu, label: string) =>
      read('choose', {
        key: page.items.find((i) => i.label.startsWith(label))!.key,
      }) as Promise<Menu>;
    const controls = await choose(homePage, 'Recording');
    const choices = await choose(controls, 'Demo');
    const change = choices.items.find((i) => i.label === 'Full')!;
    expect(change.confirm).toBe(true);
    await interactive(viewer, 'apply', { key: change.key }, async () => ({}));
    expect(service.recording.level(id)).toBe('full');
    const args = { database: id, query: sql, params: ['private_bind'] };
    const tool = (name: string) =>
      request(agent, 'tool', { name, args, expectedRevision: service.connections.revision() });
    const result = await tool('sql_query');
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result)).not.toContain('private_password');
    expect((await tool('activity-list')).isError).toBe(true);
    // The query inspection operations are gone, even for an authenticated session.
    for (const operation of ['activity-list', 'activity-page', 'activity-draft'])
      await expect(read(operation, { ...target(), source: 'history' })).rejects.toThrow();
    for (const operation of ['activity-pin', 'activity-reveal', 'activity-draft'])
      await expect(
        interactive(viewer, operation, { ...target(), key: randomUUID(), pinned: true }, auth)
      ).rejects.toThrow();
    expect(await findDurableCopies('private_')).toEqual([]);
  } finally {
    agent.close();
    viewer.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    manager.close();
  }
});

test.each([
  { query: "SELECT 'private_literal' AS value", params: [] },
  { query: 'SELECT ? AS value', params: ['private_literal'] },
  { query: 'SELECT "private_literal" AS value', params: [] },
  { query: 'SELECT "private_""literal" AS value', params: [] },
])(
  'Full excludes reflected input from durable inspection for $query',
  async ({ query, params }) => {
    await service.recording.applyRecording(id, 'full');
    const result = await service.tool(session(), 'sql_query', { database: id, query, params });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain('private_');
    expect(await findDurableCopies('private_')).toEqual([]);
    expect(history()[0]).toMatchObject({
      truncated: true,
      available: 0,
    });
  }
);

test('query and batch results are paged, and failures never echo raw driver text', async () => {
  const rec = service.recording;
  await rec.applyRecording(id, 'full');
  const db = new DatabaseSync(file);
  db.exec(
    "INSERT INTO sample SELECT 'extra', 'private_password' FROM json_each('[" +
      Array(100).fill(0).join(',') +
      "]')"
  );
  db.close();
  const result = await service.tool(session(), 'sql_query', {
    database: id,
    query: 'SELECT title,password FROM sample',
  });
  expect(result.isError).toBeFalsy();
  const { key } = history()[0];
  const page = (offset: number) => rec.page(target(), key, offset);
  expect(page(0).next).toBe(50);
  expect(page(50).rows).toHaveLength(50);
  expect(page(100)).toMatchObject({
    next: null,
    rows: [{ title: 'extra', password: '[REDACTED]' }],
  });
  expect(() => page(-1)).toThrow();
  expect(
    (
      await service.tool(session(), 'sql_batch_query', {
        database: id,
        queries: [{ query: 'SELECT title FROM sample' }, { query: 'SELECT password FROM sample' }],
      })
    ).isError
  ).toBeFalsy();
  expect(
    (
      await service.tool(session(), 'sql_query', {
        database: id,
        query: "SELECT 'private_literal' FROM missing",
      })
    ).isError
  ).toBeTruthy();
  const entries = history();
  expect(entries.map((e) => e.path).sort()).toEqual(['batch', 'batch', 'query', 'query']);
  expect(entries.some((e) => e.status === 'failed')).toBe(true);
  expect(await findDurableCopies('private_')).toEqual([]);
});

test('a failed purge rolls back the setting and retains the old revision', async () => {
  const rec = service.recording;
  await rec.applyRecording(id, 'full');
  await query();
  const old = target();
  const db = new DatabaseSync(join(home, 'activity.db'));
  db.exec("CREATE TRIGGER prevent BEFORE DELETE ON records BEGIN SELECT RAISE(FAIL,'denied'); END");
  db.close();
  await expect(rec.applyRecording(id, 'off')).rejects.toThrow();
  expect(rec.level(id)).toBe('full');
  expect(history()).toHaveLength(1);
  expect(history()[0].revision).toBe(old.revision);
});

test('making the current level explicit keeps history and prevents later global changes from affecting it', async () => {
  const rec = service.recording;
  await rec.applyRecording(null, 'full');
  await query();
  const key = history()[0].key;
  await rec.applyRecording(id, 'full');
  await rec.applyRecording(null, 'off');
  expect(history()[0].key).toBe(key);
  await rec.applyRecording(id, null);
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
});

test('restart discards orphaned result caches but keeps unrelated schema data', async () => {
  const { cache } = runtime.stores;
  cache.set('connection:' + id + ':results', pinnedCanary);
  cache.set('connection:' + id + ':schema', { tables: [] });
  cache.set('connection:missing:results', pinnedCanary);
  await restart();
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
  expect(runtime.stores.cache.get('connection:' + id + ':schema')).toEqual({ tables: [] });
});
