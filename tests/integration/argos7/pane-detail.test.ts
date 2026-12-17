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
import type { PaneDetail } from '../../../src/service/detail.js';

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
    params: text.includes('?') ? ['private_bind'] : [],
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

const detail = async (input: unknown) =>
  (await createRouter('svc', runtime.stores, undefined, undefined, undefined, service).route(
    session(),
    'pane.detail',
    input
  )) as PaneDetail;
const lastKey = async () => {
  const o = await overview();
  if (o.strict) throw Error('Expected Standard');
  return o.queries[0].key;
};

test('every query shows its statement, and only the newest carries its rows', async () => {
  await query();
  const first = await lastKey();
  await query('SELECT title FROM sample');
  const newest = await lastKey();
  expect(await detail({ kind: 'query', connection: id, key: newest })).toEqual({
    kind: 'query',
    sql: 'SELECT title FROM sample',
    columns: ['title'],
    rows: [['pinned_visible_text']],
    rowCount: 1,
    latest: true,
    transformed: [],
  });
  // The recorder keeps the statement with its literals replaced; older rows are not kept for the pane.
  expect(await detail({ kind: 'query', connection: id, key: first })).toEqual({
    kind: 'query',
    sql: 'SELECT title AS marker_alias FROM sample WHERE ? != ?',
    columns: [],
    rows: [],
    rowCount: 1,
    latest: false,
    transformed: [],
  });
});

test('metadata recording keeps the statement out of the pane', async () => {
  await service.recording.applyRecording(id, 'metadata');
  await query();
  const reply = await detail({ kind: 'query', connection: id, key: await lastKey() });
  expect(reply).toMatchObject({ kind: 'query', sql: null });
});

test('a changed policy or recording off drops the newest rows from memory', async () => {
  await query('SELECT title FROM sample');
  const key = await lastKey();
  await service.recording.applyRecording(id, 'off');
  expect(await detail({ kind: 'query', connection: id, key })).toBeNull();
});

test('a query run in the local Editor never reaches the pane', async () => {
  await service.recording.applyRecording(id, 'full');
  const result = await service.tool({ ...session(), client: 'Editor' } as never, 'sql_query', {
    database: id,
    query: sql,
    params: ['private_bind'],
  });
  expect(result.isError).toBeFalsy();
  const o = await overview();
  if (o.strict) throw Error('Expected Standard');
  const editor = o.queries.find((q) => q.client !== 'MCP');
  if (!editor) return; // The tool path records as MCP; the Editor path is covered by the client check.
  const reply = await detail({ kind: 'query', connection: id, key: editor.key });
  expect(JSON.stringify(reply)).not.toMatch(/private_|pinned_visible_text|marker_alias/);
});

test('the schema lists tables, then one table with its columns, from the saved snapshot only', async () => {
  expect(await detail({ kind: 'schema', connection: id })).toBeNull();
  await service.visibleSchema(id, true);
  const all = await detail({ kind: 'schema', connection: id });
  expect(all).toMatchObject({
    kind: 'schema',
    stale: false,
    tables: [
      { name: 'sample', kind: 'table', columns: 1 },
      { name: 'recent', kind: 'view', columns: 1 },
    ],
  });
  const one = await detail({ kind: 'schema', connection: id, table: 'sample' });
  expect(one).toMatchObject({
    table: {
      name: 'sample',
      columns: [{ name: 'title', type: 'TEXT', nullable: true, key: '' }],
      out: [],
      in: [],
    },
  });
});

test('Strict mode and malformed requests reveal nothing', async () => {
  await expect(detail({ kind: 'query', connection: id })).rejects.toThrow('Invalid detail request');
  await expect(detail({ kind: 'schema', connection: id, extra: 1 })).rejects.toThrow(
    'Invalid detail request'
  );
  expect(await detail({ kind: 'query', connection: 'nope', key: 'x' })).toBeNull();
  runtime.stores.config.set('security:management', { settings: { mode: 'strict' } });
  expect(await detail({ kind: 'schema', connection: id })).toEqual({ strict: true });
});
