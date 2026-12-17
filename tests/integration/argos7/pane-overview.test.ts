jest.unmock('sqlite3');
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { newConnection, parseFields } from '../../../src/management/connections.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { createRouter } from '../../../src/service/router.js';
import { openRuntime } from '../../../src/service/runtime.js';
import type { PaneOverview } from '../../../src/service/overview.js';

let home: string, file: string, id: string, origin: AbortController;
let runtime: Awaited<ReturnType<typeof openRuntime>>, service: ReturnType<typeof createDiagnostics>;
const sql = "SELECT title AS marker_alias FROM sample WHERE ? != 'private_literal'";
const session = () => ({
  id: 'socket',
  channel: 'local' as const,
  requestId: 'req',
  signal: new AbortController().signal,
  disconnected: origin.signal,
});
async function query(text = sql) {
  const result = await service.tool(session(), 'sql_query', {
    database: id,
    query: text,
    params: ['private_bind'],
  });
  expect(result.isError).toBeFalsy();
}
const overview = async () =>
  (await createRouter('svc', runtime.stores, undefined, undefined, undefined, service).route(
    session(),
    'pane.overview',
    null
  )) as PaneOverview;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-pane-'));
  file = home + '.sqlite';
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE sample(title TEXT); CREATE VIEW recent AS SELECT title FROM sample; INSERT INTO sample VALUES ('pinned_visible_text')"
  );
  db.close();
  origin = new AbortController();
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
  const row = newConnection('sqlite');
  id = row.id;
  await service.connections.saveConnection(
    { ...row, ...parseFields({ type: 'sqlite', file }, {}), name: 'Demo', enabled: true },
    0
  );
});
afterEach(async () => {
  origin.abort();
  await service.close();
  runtime.close();
  rmSync(home, { force: true, recursive: true });
  rmSync(file, { force: true });
});

test('recent queries show operation and tables, never SQL text, literals or values', async () => {
  await query();
  const o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.queries).toEqual([
    {
      key: expect.any(String),
      at: expect.any(Number),
      connection: 'Demo',
      connectionId: id,
      client: expect.any(String),
      operation: 'SELECT',
      tables: ['sample'],
      status: 'ok',
      rowCount: 1,
      elapsedMs: expect.any(Number),
      cached: false,
      truncated: false,
      pinned: false,
    },
  ]);
  expect(JSON.stringify(o)).not.toMatch(/private_|marker_alias|pinned_visible_text|socket|req\b/);
});

test('connections report last use, counts and schema freshness without object names', async () => {
  let o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.connections).toEqual([
    { id, name: 'Demo', lastAt: null, total: 0, errors: 0, schema: null },
  ]);
  await query();
  await service.visibleSchema(id, true);
  o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.connections).toEqual([
    {
      id,
      name: 'Demo',
      lastAt: expect.any(Number),
      total: 1,
      errors: 0,
      schema: { tables: 1, views: 1, refreshedAt: expect.any(Number), stale: false },
    },
  ]);
  expect(JSON.stringify(o.connections)).not.toMatch(/sample|recent/);
});

test('pins are marked and recording off leaves nothing to show', async () => {
  await query();
  const rec = service.recording;
  const target = { id, revision: service.connections.get(id).revision };
  rec.pin(target, rec.list(target, 'history').entries[0].key, true);
  let o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.queries.map((q) => q.pinned)).toEqual([true]);
  await rec.applyRecording(id, 'off');
  await query();
  o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.queries).toEqual([]);
  expect(o.connections[0]).toMatchObject({ lastAt: null, total: 0 });
});

test('audit rows carry time, action, decision and connection name only', async () => {
  await query();
  const o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.audit.length).toBeGreaterThan(0);
  for (const event of o.audit) {
    expect(Object.keys(event).sort()).toEqual(
      ['action', 'at', 'decision', 'key', ...(event.connection ? ['connection'] : [])].sort()
    );
    if (event.connection) expect(event.connection).toBe('Demo');
  }
});

test('Strict mode withholds the whole overview', async () => {
  await query();
  runtime.stores.config.set('security:management', {
    settings: { mode: 'strict', idleMs: 60000 },
    verifier: { salt: 'x', hash: 'y' },
  });
  expect(await overview()).toEqual({ strict: true });
});

test('one unreadable connection does not empty the overview', async () => {
  await query();
  const broken = newConnection('sqlite');
  await service.connections.saveConnection(
    { ...broken, ...parseFields({ type: 'sqlite', file }, {}), name: 'Broken', enabled: true },
    service.connections.revision()
  );
  const key = 'connection:' + broken.id;
  runtime.stores.config.set(key, {
    ...runtime.stores.config.get<Record<string, unknown>>(key),
    policyId: 'missing-profile',
  });
  runtime.stores.config.set('audit:9999-ghost', {
    at: new Date().toISOString(),
    session: 's',
    request: 'r',
    action: 'execution',
    decision: 'completed',
    connection: 'gone',
  });
  const o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.queries.map((q) => q.connection)).toEqual(['Demo']);
  expect(o.connections.map((c) => c.name).sort()).toEqual(['Broken', 'Demo']);
  expect(o.audit.length).toBeGreaterThan(0);
});

test('a connection list or audit read that throws still answers with what it can', async () => {
  await query();
  jest.spyOn(service.connections, 'list').mockImplementation(() => {
    throw Error('Invalid identifier');
  });
  const rows = runtime.stores.config.rows.bind(runtime.stores.config);
  jest.spyOn(runtime.stores.config, 'rows').mockImplementation(((prefix: string) => {
    if (prefix === 'audit:') throw Error('corrupt');
    return rows(prefix);
  }) as never);
  const o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.connections.map((c) => c.name)).toEqual(['Demo']);
  expect(o.audit).toEqual([]);
  jest.restoreAllMocks();
});

test('a malformed stored connection row hides only itself', async () => {
  await query();
  runtime.stores.config.set('connection:leftover', { name: 'Leftover', enabled: true });
  expect(service.connections.list().map((row) => row.name)).toEqual(['Demo']);
  const o = await overview();
  if (o.strict) throw Error('Expected Standard');
  expect(o.queries.map((q) => q.connection)).toEqual(['Demo']);
  expect(o.connections.map((c) => c.name)).toEqual(['Demo']);
});
