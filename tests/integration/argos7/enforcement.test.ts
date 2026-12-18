jest.unmock('sqlite3');
jest.unmock('pg');
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import {
  MSSQLAdapter,
  MySQLAdapter,
  PostgreSQLAdapter,
} from '../../../src/database/adapters/index.js';
import type { DatabaseConnection } from '../../../src/types/index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { newConnection, parseFields } from '../../../src/management/connections.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { builtins } from '../../../src/policy/evaluate.js';
import { openRuntime } from '../../../src/service/runtime.js';
import { createRouter } from '../../../src/service/router.js';
import { managedTools } from '../../../src/tools/tool-definitions.js';
import type { MCPToolResponse } from '../../../src/types/index.js';
import { SQLiteAdapter } from '../../../src/database/adapters/sqlite.js';

const retired = [
  'sql_add_database',
  'sql_update_database',
  'sql_remove_database',
  'sql_get_config',
  'sql_set_mcp_configurable',
];
const names = [
  'sql_query',
  'sql_batch_query',
  'sql_analyze_performance',
  'sql_list_databases',
  'sql_get_schema',
  'sql_test_connection',
  'sql_refresh_schema',
  'sql_get_metrics',
];
const canary = 'private_canary';
let home: string,
  db: DatabaseSync,
  runtime: Awaited<ReturnType<typeof openRuntime>>,
  service: ReturnType<typeof createDiagnostics>,
  id: string;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-enforce-'));
  const file = join(home, 'fixture.sqlite');
  db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE sample (id INTEGER, password TEXT); INSERT INTO sample VALUES (1,'" +
      canary +
      "'); CREATE VIEW unsafe AS SELECT * FROM sample"
  );
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
  const draft = newConnection('sqlite');
  id = draft.id;
  await service.connections.saveConnection(
    {
      ...draft,
      ...parseFields({ type: 'sqlite', file, select_only: 'false' }, {}),
      name: 'Demo',
      enabled: true,
      policyId: 'developer',
    },
    0
  );
});
afterEach(async () => {
  jest.restoreAllMocks();
  await service.close();
  runtime.close();
  db.close();
  rmSync(home, { force: true, recursive: true });
});
const session = {
  channel: 'local' as const,
  id: 'socket',
  requestId: 'call',
  signal: new AbortController().signal,
};
function call(name: string, args: Record<string, unknown> = {}, signal = session.signal) {
  return createRouter(
    'owner',
    runtime.stores,
    undefined,
    undefined,
    service.approvals,
    service
  ).route({ ...session, signal }, 'tool', {
    name,
    args,
    expectedRevision: service.connections.revision(),
  }) as Promise<MCPToolResponse>;
}
const editor = (sql: string) =>
  createRouter('owner', runtime.stores, undefined, undefined, service.approvals, service).route(
    session,
    'editor',
    { id, revision: service.connections.get(id).revision, sql }
  ) as Promise<MCPToolResponse>;
const query = (query: string, params: unknown[] = []) =>
  call('sql_query', { database: 'Demo', query, params });
const read = 'SELECT id, password AS alias FROM sample';
const data = (response: MCPToolResponse) => {
  expect(response.isError).toBeFalsy();
  expect(JSON.stringify(response)).not.toContain(canary);
  return JSON.parse(response.content[0].text);
};
test('only the managed registry is discoverable or callable', async () => {
  expect(
    managedTools()
      .map((t) => t.name)
      .sort()
  ).toEqual([...names].sort());
  for (const unavailable of [
    ...retired,
    'management.prepare',
    'unlock',
    'approval-approve',
    'reveal',
    'constructor',
  ]) {
    await expect(call(unavailable)).resolves.toMatchObject({ isError: true });
  }
  await expect(
    call('sql_query', { database: id, query: read, profile: 'unrestricted' })
  ).resolves.toMatchObject({ isError: true });
});
test('the service has no editor route: every query comes from a client tool', async () => {
  await expect(editor('SELECT 1')).rejects.toThrow();
});
test('policy denies analysis, partial batches and disabled targets before opening a driver', async () => {
  const opened = jest.spyOn(SQLiteAdapter.prototype, 'connect');
  const query = 'DELETE FROM sample';
  for (const request of [
    call('sql_analyze_performance', { database: id, query }),
    call('sql_batch_query', { database: id, queries: [{ query }, { query: 'DROP TABLE sample' }] }),
  ])
    expect((await request).isError).toBe(true);
  expect(service.approvals.list()).toEqual([]);
  service.connections.setEnabled(id, false, 1);
  for (const name of names.filter((n) => n !== 'sql_list_databases'))
    expect(
      (
        await call(name, {
          database: id,
          ...(name === 'sql_batch_query'
            ? { queries: [{ query: read }] }
            : name === 'sql_query' || name === 'sql_analyze_performance'
              ? { query: read }
              : {}),
        })
      ).isError
    ).toBe(true);
  expect(data(await call('sql_list_databases'))).toEqual([]);
  const deniedDriverCalls = opened.mock.calls.length;
  expect(deniedDriverCalls).toBe(0);
});
test('only projected rows reach cache, batch and analysis', async () => {
  await service.recording.applyRecording(id, 'full');
  const run = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  expect(data(await query(read)).rows[0]).toMatchObject({ id: 1 });
  expect(data(await query(read)).cached).toBe(true);
  expect(run.mock.calls.filter(([, sql]) => sql === read)).toHaveLength(1);
  expect(data(await call('sql_analyze_performance', { database: id, query: read }))).toMatchObject({
    rowCount: 1,
  });
  const batch = data(
    await call('sql_batch_query', {
      database: id,
      queries: [
        { query: 'UPDATE sample SET id = ? WHERE id = ?', params: [2, 1] },
        { query: read },
      ],
      transaction: true,
    })
  );
  expect(batch.results[1].rows[0].id).toBe(2);
  expect(data(await query(read)).rows[0].id).toBe(2);
  expect(JSON.stringify(runtime.stores.config.entries('audit:'))).not.toMatch(
    /private_canary|UPDATE|password/
  );
  expect(JSON.stringify(await query('SELECT * FROM ' + canary))).not.toContain(canary);
});
test('restricts fresh discovery, rejects views and wildcard, denies prior cached reads and metrics on policy change', async () => {
  data(await query(read));
  const profile = {
    ...builtins[0],
    id: 'custom',
    revision: 1,
    objects: { ...builtins[0].objects, columns: { allow: [], exclude: ['password'] } },
  };
  runtime.stores.config.set('policy:custom', profile);
  await service.connections.saveConnection(
    { ...service.connections.get(id), policyId: profile.id },
    1
  );
  for (const name of ['sql_get_schema', 'sql_refresh_schema']) {
    const tables = data(await call(name, { database: id })).tables;
    expect(tables).toEqual([{ schema: 'main', name: 'sample', kind: 'table', columns: ['id'] }]);
  }
  expect(data(await query('SELECT id FROM main.sample')).rows[0].id).toBe(1);
  for (const sql of [read, 'SELECT * FROM sample', 'SELECT id FROM unsafe'])
    expect((await query(sql)).isError).toBe(true);
  runtime.stores.config.set('policy:custom', {
    ...profile,
    revision: 2,
    rules: { ...profile.rules, read: 'deny', discovery: 'deny' },
  });
  for (const name of [
    'sql_get_metrics',
    'sql_test_connection',
    'sql_get_schema',
    'sql_refresh_schema',
  ])
    expect((await call(name, { database: id })).isError).toBe(true);
  expect((await query('SELECT id FROM main.sample')).isError).toBe(true);
  expect(data(await call('sql_get_metrics'))).toEqual([]);
});
test('approval cancellation and stale approvals issue no statements', async () => {
  const run = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  const controller = new AbortController();
  const deleting = () =>
    call('sql_query', { database: id, query: 'DELETE FROM sample' }, controller.signal);
  const result = deleting();
  expect(service.approvals.list()).toHaveLength(1);
  controller.abort();
  expect((await result).isError).toBe(true);
  jest.spyOn(service.approvals, 'awaitDecision').mockImplementationOnce(async () => {
    service.connections.setEnabled(id, false, 1);
    return true;
  });
  expect((await query('DELETE FROM sample')).isError).toBe(true);
  expect(run).not.toHaveBeenCalled();
});
test('managed stdio never exposes legacy tools or consults the legacy configuration', async () => {
  await service.close();
  runtime.close();
  const client = new Client({ name: 'QA', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve('src/cli.ts'), 'serve', '--managed-home', home],
    cwd: home,
    env: {
      PATH: process.env.PATH!,
      HOME: home,
      ARGOS_SERVICE_IDLE_MS: '150',
      NODE_OPTIONS: '--import=' + pathToFileURL(resolve('tests/fixtures/ts-loader.mjs')).href,
    },
    stderr: 'pipe',
  });
  const errors: Error[] = [];
  client.onerror = (e) => errors.push(e);
  let logs = '';
  transport.stderr!.on('data', (d) => (logs += d));
  try {
    await client.connect(transport);
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools.sort()).toEqual([...names].sort());
    for (const name of retired) {
      expect(tools).not.toContain(name);
      expect((await client.callTool({ name, arguments: {} })).isError).toBe(true);
    }
    const answer = await client.callTool({
      name: 'sql_query',
      arguments: { query: read, database: 'Demo' },
    });
    expect(answer.isError).toBeFalsy();
    expect(JSON.stringify(answer)).not.toContain(canary);
    expect(logs).not.toContain(canary);
    expect(errors).toEqual([]);
  } finally {
    await client.close();
    await new Promise((r) => setTimeout(r, 450));
  }
}, 15000);

test('exact SQL and parameter values remain distinct, an approval is required even on a hit', async () => {
  const profile = {
    ...builtins[0],
    id: 'custom',
    revision: 1,
    rules: { ...builtins[0].rules, read: 'approve' },
  };
  runtime.stores.config.set('policy:custom', profile);
  await service.connections.saveConnection(
    { ...service.connections.get(id), policyId: profile.id },
    1
  );
  await service.recording.applyRecording(id, 'full');
  const approval = jest.spyOn(service.approvals, 'awaitDecision').mockResolvedValue(true);
  const driver = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  for (const value of ['A  B', 'a b'])
    expect(data(await query("SELECT '" + value + "' AS x")).rows[0].x).toBe(value);
  for (const value of ['one', 'two'])
    expect(data(await query('SELECT ? AS x', [value])).rows[0].x).toBe(value);
  expect(data(await query('SELECT ? AS x', ['one'])).cached).toBe(true);
  approval.mockResolvedValueOnce(false);
  expect((await query('SELECT ? AS x', ['one'])).isError).toBe(true);
  expect(driver).toHaveBeenCalledTimes(4);
  expect(approval).toHaveBeenCalledTimes(6);
  expect(JSON.stringify(runtime.stores.config.entries('audit:'))).not.toContain('A  B');
});
test('revocation while a driver is running suppresses delivery and stops the rest of the batch', async () => {
  const driver = jest
    .spyOn(SQLiteAdapter.prototype, 'executeQuery')
    .mockImplementationOnce(async () => {
      service.connections.setEnabled(id, false, 1);
      return {
        rows: [{ unmasked: canary }],
        rowCount: 1,
        fields: ['unmasked'],
        truncated: false,
        execution_time_ms: 1,
      };
    });
  const response = await call('sql_batch_query', {
    database: id,
    queries: [{ query: 'SELECT 1' }, { query: 'UPDATE sample SET id = 4' }],
  });
  expect(driver).toHaveBeenCalledTimes(1);
  expect(response.isError).toBe(true);
  expect(JSON.stringify(response)).not.toContain(canary);
  expect(db.prepare('SELECT id FROM sample').get()?.id).toBe(1);
});
test('expired or changed catalog after approval prevents a restricted read', async () => {
  const profile = {
    ...builtins[0],
    id: 'custom',
    revision: 1,
    rules: { ...builtins[0].rules, read: 'approve' },
    objects: { ...builtins[0].objects, columns: { allow: [], exclude: ['password'] } },
  };
  runtime.stores.config.set('policy:custom', profile);
  await service.connections.saveConnection(
    { ...service.connections.get(id), policyId: profile.id },
    1
  );
  const approval = jest
    .spyOn(service.approvals, 'awaitDecision')
    .mockImplementationOnce(async () => {
      db.exec('ALTER TABLE sample ADD COLUMN changed TEXT');
      return true;
    });
  const driver = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  const sql = 'SELECT id FROM main.sample';
  expect((await query(sql)).isError).toBe(true);
  expect(approval).toHaveBeenCalled();
  expect(driver.mock.calls.filter(([, text]) => text === sql)).toHaveLength(0);
});
test('oversized rows are explicitly truncated, and analysis never echoes SQL or the plan', async () => {
  const large = '"'.repeat(600000);
  const result = await query('SELECT ? AS x', [large]);
  expect(data(result)).toMatchObject({ truncated: true, rowCount: 1, rows: [] });
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(1048576);
  const analysis = data(
    await call('sql_analyze_performance', {
      database: id,
      query: "SELECT * FROM sample WHERE password = '" + canary + "'",
    })
  );
  expect(analysis.recommendations).toContain('Select only the columns you need.');
});
test('forged internal targets never relax the adapter ceiling', async () => {
  const row = service.connections.get(id);
  await service.connections.saveConnection(
    { ...row, config: { ...row.config, select_only: true } },
    1
  );
  const q = service.execution.prepare(id, {
    session: session.id,
    client: 'MCP',
    path: 'query',
    statements: [{ sql: 'UPDATE sample SET id=2' }],
  });
  const driver = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  await expect(
    service.execution.execute({ ...q, target: { ...q.target, selectOnly: false } }, session.signal)
  ).rejects.toThrow();
  expect(driver).not.toHaveBeenCalled();
});
test('MySQL streams native executes with exact binds and rejects streaming fallback', async () => {
  const execute = jest.fn(() => ({ stream: () => Readable.from([{ x: 1 }, { x: 2 }]) }));
  const query = jest.fn();
  const driver = new MySQLAdapter({ type: 'mysql' });
  const options = { signal: session.signal, limit: 1 };
  const sql = 'SELECT ? AS x';
  const result = await driver.executeQuery(
    { connection: { query, execute } } as unknown as DatabaseConnection,
    sql,
    [canary],
    options
  );
  expect(result.rows).toEqual([{ x: 1 }]);
  expect(result.truncated).toBe(true);
  expect(execute).toHaveBeenCalledWith(sql, [canary]);
  expect(query).not.toHaveBeenCalled();
  await expect(
    driver.executeQuery({} as DatabaseConnection, sql, [canary], options)
  ).rejects.toThrow();
});
test('SQL Server maps only positional slots, binds native values and bounds streamed rows', async () => {
  const request = Object.assign(new EventEmitter(), {
    input: jest.fn(),
    query: jest.fn((_sql: string, done: () => void) => {
      request.emit('row', { x: 1 });
      request.emit('row', { x: 2 });
      done();
    }),
  });
  const pool = { request: () => request } as unknown as DatabaseConnection;
  const result = await new MSSQLAdapter({ type: 'mssql' }).executeQuery(
    pool,
    "SELECT '?' AS t, ? AS x /* ? */ -- ?\r, ? AS y",
    [canary, false],
    { signal: session.signal, limit: 1 }
  );
  expect(request.input.mock.calls).toEqual([
    ['param0', canary],
    ['param1', false],
  ]);
  expect(request.query.mock.calls[0][0]).toBe(
    "SELECT '?' AS t, @param0 AS x /* ? */ -- ?\r, @param1 AS y"
  );
  expect(result).toMatchObject({ rows: [{ x: 1 }], truncated: true, rowCount: 2 });
});
test('each driver reports how many rows a write changed', async () => {
  const options = { signal: session.signal, limit: 1 };
  const sql = 'DELETE FROM orders WHERE id = 1';
  class ResultSetHeader {
    affectedRows = 3;
  }
  const mysql = await new MySQLAdapter({ type: 'mysql' }).executeQuery(
    {
      connection: { query: () => ({ stream: () => Readable.from([new ResultSetHeader()]) }) },
    } as unknown as DatabaseConnection,
    sql,
    [],
    options
  );
  expect(mysql).toMatchObject({ rows: [], rowCount: 3, truncated: false });

  const postgres = (result: unknown) =>
    new PostgreSQLAdapter({ type: 'postgresql' }).executeQuery(
      {
        query: (stream: EventEmitter) => stream.emit('end', result),
      } as unknown as DatabaseConnection,
      sql,
      [],
      options
    );
  expect(await postgres({ rowCount: 3 })).toMatchObject({
    rows: [],
    rowCount: 3,
    truncated: false,
  });
  // CREATE TABLE and the like carry no count.
  expect(await postgres({ rowCount: null })).toMatchObject({ rowCount: 0 });

  const mssql = (rowsAffected: number[]) => {
    const request = Object.assign(new EventEmitter(), {
      query: (_sql: string, done: (error: null, result: unknown) => void) =>
        done(null, { rowsAffected }),
    });
    return new MSSQLAdapter({ type: 'mssql' }).executeQuery(
      { request: () => request } as unknown as DatabaseConnection,
      sql,
      [],
      options
    );
  };
  // A trigger reports its own counts first, the statement itself comes last.
  expect(await mssql([7, 3])).toMatchObject({ rows: [], rowCount: 3, truncated: false });
  expect(await mssql([])).toMatchObject({ rowCount: 0 });
});
test('a write reports the rows it changed, and nothing left over from an earlier statement', async () => {
  db.exec(
    'CREATE TABLE log (id INTEGER); CREATE TRIGGER logged AFTER UPDATE ON sample BEGIN INSERT INTO log VALUES (1), (2), (3); END'
  );
  await service.connections.saveConnection(
    { ...service.connections.get(id), policyId: 'unrestricted' },
    1
  );
  const reply = await call('sql_batch_query', {
    database: id,
    queries: [
      { query: 'INSERT INTO sample (id) VALUES (2)' },
      { query: 'UPDATE sample SET id = 5' },
      { query: 'SELECT id FROM sample WHERE id = 1' },
      { query: 'DELETE FROM sample WHERE id = 1' },
      { query: '/* both */ DELETE FROM sample WHERE id = 5' },
    ],
  });
  const { results } = data(reply);
  expect(results.map((r: { rowCount: number }) => r.rowCount)).toEqual([1, 2, 0, 0, 2]);
  expect(results.every((r: { truncated: boolean }) => !r.truncated)).toBe(true);
});
test('a statement that changes no rows does not repeat the count of the write before it', async () => {
  const driver = new SQLiteAdapter({ type: 'sqlite', file: join(home, 'fixture.sqlite') });
  const connection = await driver.connect();
  try {
    const count = async (sql: string) => (await driver.executeQuery(connection, sql)).rowCount;
    expect(await count('INSERT INTO sample (id) VALUES (2), (3)')).toBe(2);
    expect(await count('CREATE TABLE other (id INTEGER)')).toBe(0);
    expect(await count('DELETE FROM sample WHERE id = 99')).toBe(0);
  } finally {
    await driver.disconnect(connection);
  }
});
test('a read grant cannot be substituted for denied catalog discovery', async () => {
  const profile = {
    ...builtins[0],
    id: 'custom',
    revision: 1,
    rules: { ...builtins[0].rules, discovery: 'deny' },
  };
  runtime.stores.config.set('policy:custom', profile);
  await service.connections.saveConnection(
    { ...service.connections.get(id), policyId: profile.id },
    1
  );
  const driver = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  expect(data(await call('sql_list_databases'))).toEqual([]);
  const sql = 'SELECT sql FROM main."sqlite_schema"';
  for (const request of [
    query(sql),
    call('sql_batch_query', { database: id, queries: [{ query: sql }] }),
    call('sql_analyze_performance', { database: id, query: sql }),
  ]) {
    expect((await request).isError).toBe(true);
  }
  expect(driver).not.toHaveBeenCalled();
  expect(data(await query('SELECT id FROM sample')).rows).toEqual([{ id: 1 }]);
});
test('failed transaction rolls back without driver replay or original values in audit or response', async () => {
  const run = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  const result = await call('sql_batch_query', {
    database: id,
    queries: [
      { query: 'UPDATE sample SET id = 9' },
      { query: 'SELECT * FROM ' + canary },
      { query: 'SELECT id FROM sample' },
    ],
    transaction: true,
  });
  expect(run).toHaveBeenCalledTimes(2);
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result)).not.toContain(canary);
  expect(JSON.stringify(runtime.stores.config.entries('audit:'))).not.toContain(canary);
  expect(db.prepare('SELECT id FROM sample').get()?.id).toBe(1);
});

async function streamingTransaction() {
  const row = service.connections.get(id);
  runtime.stores.config.set('connection:' + id, {
    ...row,
    config: { type: 'mssql', select_only: false },
  });
  const { connectionManager } = await service.acquire(id, row.revision);
  let busy = false;
  let completed!: () => void;
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const request = Object.assign(new EventEmitter(), {
    cancel: jest.fn(),
    query: jest.fn((_sql: string, done: () => void) => {
      busy = true;
      completed = () => {
        busy = false;
        done();
      };
      started();
    }),
  });
  const tx = {
    begin: jest.fn(async () => undefined),
    request: () => request,
    rollback: jest.fn(async () => {
      if (busy) throw Error('EREQINPROG');
    }),
    commit: jest.fn(async () => undefined),
  };
  const connection = { transaction: () => tx } as unknown as DatabaseConnection;
  jest.spyOn(connectionManager, 'getConnection').mockResolvedValue({ connection, type: 'mssql' });
  jest.spyOn(connectionManager, 'getAdapter').mockReturnValue(new MSSQLAdapter({ type: 'mssql' }));
  const close = jest.spyOn(connectionManager, 'closeConnection').mockResolvedValue();
  const controller = new AbortController();
  const result = call(
    'sql_batch_query',
    {
      database: id,
      transaction: true,
      queries: [{ query: 'UPDATE sample SET id = 2' }, { query: 'SELECT id FROM sample' }],
    },
    controller.signal
  );
  await running;
  return { request, tx, close, controller, result, complete: completed };
}
test.each(['error', 'cancel'])(
  'SQL Server transaction drains a delayed stream after %s before rollback',
  async (mode) => {
    const { request, tx, close, controller, result, complete } = await streamingTransaction();
    if (mode === 'cancel') controller.abort();
    request.emit('error', Error(canary));
    request.emit('error', Error('second diagnostic'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(tx.rollback).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    complete();
    const response = await result;
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain(canary);
    expect(tx.rollback).toHaveBeenCalledTimes(1);
    expect(tx.commit).not.toHaveBeenCalled();
    expect(request.query).toHaveBeenCalledTimes(1);
    expect(request.cancel).toHaveBeenCalledTimes(mode === 'cancel' ? 1 : 0);
  }
);
test('SQL Server transaction bounds a stalled cancellation and rolls back on late completion', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  try {
    const { tx, controller, close, complete, result } = await streamingTransaction();
    controller.abort();
    await jest.advanceTimersByTimeAsync(5100);
    expect((await result).isError).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(tx.rollback).not.toHaveBeenCalled();
    complete();
    await new Promise((resolve) => setImmediate(resolve));
    expect(tx.rollback).toHaveBeenCalledTimes(1);
    expect(tx.commit).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
test('SQL Server transaction retires a handle when rollback never settles', async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
  try {
    const { request, tx, close, complete, result } = await streamingTransaction();
    tx.rollback.mockImplementationOnce(() => new Promise<void>(() => undefined));
    request.emit('error', Error(canary));
    complete();
    await jest.advanceTimersByTimeAsync(5100);
    expect((await result).isError).toBe(true);
    expect(tx.rollback).toHaveBeenCalledTimes(1);
    expect(tx.commit).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
