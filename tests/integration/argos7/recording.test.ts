jest.unmock('sqlite3');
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
const draft = "SELECT draft_marker FROM sample WHERE title = 'private_draft'";
const target = () => ({ id, revision: service.connections.get(id).revision });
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
  ['off', false, false, false, false, false],
  ['metadata', true, true, false, false, false],
  ['sql', true, true, true, false, false],
  ['full', true, true, true, true, true],
  ['ephemeral', true, false, true, true, false],
] as const)(
  '%s limits live inspection, pins, cache, drafts, spool and restart without limiting delivery',
  async (level, live, persist, text, rows, cache) => {
    const rec = service.recording;
    expect(rec.level(id)).toBe('metadata');
    await rec.applyRecording(id, level);
    expect((await query()).rows[0].marker_alias).toBe(pinnedCanary);
    expect(!!(await query()).cached).toBe(cache);
    const feed = rec.list(target(), 'live');
    expect(feed.level).toBe(level);
    expect(feed.entries).toHaveLength(live ? 2 : 0);
    expect(rec.list(target(), 'history').entries).toHaveLength(persist ? 2 : 0);
    if (live) {
      const summary = feed.entries[0];
      expect(summary).toMatchObject({ status: 'ok', rowCount: 1, elapsedMs: expect.any(Number) });
      const page = rec.page(target(), summary.key, 'live', 0);
      expect(page.sql?.includes('marker_alias') ?? false).toBe(text);
      expect(page.rows?.[0]?.marker_alias).toBe(rows ? pinnedCanary : undefined);
      expect(JSON.stringify(page)).not.toContain('private_');
    }
    const key = feed.entries[0]?.key ?? 'absent';
    const history = rec.list(target(), 'history').entries[0]?.key;
    if (persist) {
      rec.pin(target(), key, true);
      expect(rec.list(target(), 'pins').entries).toHaveLength(1);
    } else expect(() => rec.pin(target(), key, true)).toThrow();
    if (persist && text) rec.saveDraft(target(), draft);
    else expect(() => rec.saveDraft(target(), draft)).toThrow();
    expect(await findDurableCopies('private_')).toEqual([]);
    expect(!!(await findDurableCopies('marker_alias')).length).toBe(persist && text);
    expect(!!(await findDurableCopies(pinnedCanary)).length).toBe(cache);
    expect(runtime.stores.config.entries('audit:').length).toBeGreaterThan(0);
    expect(JSON.stringify(runtime.stores.config.entries('audit:'))).not.toMatch(
      /SELECT|marker_alias|private_/
    );
    origin.abort();
    expect(rec.list(target(), 'live').entries).toEqual([]);
    await restart();
    expect(service.recording.level(id)).toBe(level);
    expect(service.recording.list(target(), 'pins').entries).toHaveLength(persist ? 1 : 0);
    expect(service.recording.draft(target())).toBe(
      persist && text ? 'SELECT draft_marker FROM sample WHERE title = ?' : null
    );
    if (persist)
      expect(service.recording.page(target(), history, 'history', 0).rows?.[0]?.marker_alias).toBe(
        cache ? pinnedCanary : undefined
      );
    expect((await query()).cached).toBeUndefined();
  }
);

test('global changes respect overrides and switching to Ephemeral securely removes every pinned copy', async () => {
  const rec = service.recording;
  await rec.applyRecording(null, 'full');
  await query();
  const key = rec.list(target(), 'history').entries[0].key;
  rec.pin(target(), key, true);
  rec.saveDraft(target(), draft);
  runtime.stores.backup(join(home, 'backup'));
  expect(await findDurableCopies(pinnedCanary)).toEqual(['activity.db']);
  runtime.stores.cache.set('connection:' + id + ':results', pinnedCanary);
  const old = target();
  await rec.applyRecording(null, 'ephemeral');
  expect(() => rec.page(old, key, 'history', 0)).toThrow();
  expect(rec.list(target(), 'live').entries).toEqual([]);
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
  expect(await findDurableCopies('draft_marker')).toEqual([]);
  expect(await findDurableCopies('marker_alias')).toEqual([]);
  await rec.applyRecording(id, 'sql');
  await query();
  await rec.applyRecording(null, 'off');
  expect(rec.level(id)).toBe('sql');
  expect(rec.list(target(), 'history').entries).toHaveLength(1);
  await rec.applyRecording(id, null);
  await restart();
  expect(service.recording.level(id)).toBe('off');
  expect(await findDurableCopies('marker_alias')).toEqual([]);
});

test('a late driver cannot write history, publish live rows or refill a cache after tighter policy', async () => {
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
  expect(service.recording.list(target(), 'live').entries).toEqual([]);
  expect((await query()).cached).toBeUndefined();
});

test('editing redaction, disabling and removing a target fences earlier records, including after recovery', async () => {
  const rec = service.recording;
  await rec.applyRecording(id, 'full');
  await query();
  const stale = target();
  const key = rec.list(stale, 'history').entries[0].key;
  const previous = runtime.stores.activity.entries();
  await service.connections.saveConnection(
    { ...service.connections.get(id), redactionId: 'strict' },
    service.connections.revision()
  );
  expect(() => rec.page(stale, key, 'history', 0)).toThrow();
  expect(await findDurableCopies(pinnedCanary)).toEqual([]);
  for (const [k, v] of previous) runtime.stores.activity.set(k, v);
  expect(rec.list(target(), 'history').entries).toEqual([]);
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

test('live inspection expires even when the origin remains connected', async () => {
  const rec = service.recording;
  await rec.applyRecording(id, 'ephemeral');
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  await query();
  const entry = rec.list(target(), 'live').entries[0];
  expect(rec.page(target(), entry.key, 'live', 0).rows).toHaveLength(1);
  jest.advanceTimersByTime(60000);
  expect(() => rec.page(target(), entry.key, 'live', 0)).toThrow();
  expect(rec.list(target(), 'live').entries).toEqual([]);
});

test('only authenticated management can configure, inspect, pin and reveal an eligible live result once', async () => {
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
  const list = (source: string) =>
    read('activity-list', { ...target(), source }) as Promise<{ entries: { key: string }[] }>;
  const reveal = (key: string) =>
    interactive(viewer, 'activity-reveal', { ...target(), key }, auth);
  try {
    await expect(list('history')).rejects.toThrow();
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
    await expect(
      request(agent, 'management.read', {
        operation: 'activity-list',
        input: { ...target(), source: 'live' },
      })
    ).rejects.toThrow();
    const { key } = (await list('live')).entries[0];
    const history = (await list('history')).entries[0].key;
    const page = (source: string) =>
      read('activity-page', {
        ...target(),
        source,
        key: source === 'live' ? key : history,
        offset: 0,
      });
    expect(await page('live')).toMatchObject({
      canReveal: true,
      rows: [{ marker_alias: pinnedCanary, password: '[REDACTED]' }],
    });
    expect(await page('history')).toMatchObject({ canReveal: false });
    await expect(reveal(history)).rejects.toThrow();
    await interactive(viewer, 'activity-pin', { ...target(), key, pinned: true }, async () => ({}));
    expect((await list('pins')).entries[0].key).toBe(history);
    await interactive(viewer, 'activity-draft', { ...target(), sql: draft }, async (challenge) => {
      expect(JSON.stringify(challenge)).not.toContain('private_draft');
      return {};
    });
    expect(await read('activity-draft', target())).toContain('draft_marker');
    await expect(
      interactive(viewer, 'activity-reveal', { ...target(), key }, async () => ({}))
    ).rejects.toThrow();
    expect(await reveal(key)).toMatchObject({ cells: [{ value: 'private_password' }] });
    await expect(reveal(key)).rejects.toThrow();
    expect(await findDurableCopies('private_')).toEqual([]);
    revoke = true;
    await expect(page('history')).rejects.toThrow();
    await request(viewer, 'management.lock', null);
    await expect(page('live')).rejects.toThrow();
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
    expect(service.recording.list(target(), 'history').entries[0]).toMatchObject({
      truncated: true,
      available: 0,
    });
  }
);

test('read-only editor and batch results are paged, and failures never echo raw driver text', async () => {
  const rec = service.recording;
  await rec.applyRecording(id, 'full');
  const db = new DatabaseSync(file);
  db.exec(
    "INSERT INTO sample SELECT 'extra', 'private_password' FROM json_each('[" +
      Array(100).fill(0).join(',') +
      "]')"
  );
  db.close();
  const result = await service.editor(
    session(),
    id,
    target().revision,
    'SELECT title,password FROM sample'
  );
  expect(result.isError).toBeFalsy();
  const { key } = rec.list(target(), 'history').entries[0];
  const page = (offset: number) => rec.page(target(), key, 'history', offset);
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
  const entries = rec.list(target(), 'history').entries;
  expect(entries.map((e) => e.path).sort()).toEqual(['batch', 'batch', 'editor', 'query']);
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
  expect(rec.list(old, 'history').entries).toHaveLength(1);
});

test('making the current level explicit preserves pins and prevents later global changes from affecting them', async () => {
  const rec = service.recording;
  await rec.applyRecording(null, 'full');
  await query();
  const old = target();
  const key = rec.list(old, 'history').entries[0].key;
  rec.pin(old, key, true);
  await rec.applyRecording(id, 'full');
  await rec.applyRecording(null, 'off');
  expect(rec.list(old, 'pins').entries[0].key).toBe(key);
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
