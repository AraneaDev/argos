jest.unmock('sqlite3');
import { once } from 'node:events';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SQLiteAdapter } from '../../../src/database/adapters/sqlite.js';
import { newConnection, parseFields } from '../../../src/management/connections.js';
import { managementController } from '../../../src/management/controller.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { builtins, type Decision } from '../../../src/policy/evaluate.js';
import { createManagement } from '../../../src/policy/session.js';
import { catalog, inspectStructure } from '../../../src/service/catalog.js';
import { handshake, serve } from '../../../src/service/protocol.js';
import { createRouter, request } from '../../../src/service/router.js';
import { openRuntime } from '../../../src/service/runtime.js';
import type { Menu } from '../../../src/ui/menu.js';
import { interactive } from '../../../src/ui/security.js';

let home: string, id: string, db: DatabaseSync;
let runtime: Awaited<ReturnType<typeof openRuntime>>, service: ReturnType<typeof createDiagnostics>;
const session = {
  channel: 'local' as const,
  id: 'mcp',
  requestId: 'call',
  signal: new AbortController().signal,
};
function permissions(revision: number, discovery: Decision = 'allow', restricted = true) {
  const base = builtins[0];
  runtime.stores.config.set('policy:sample', {
    ...base,
    id: 'sample',
    revision,
    rules: { ...base.rules, discovery },
    objects: restricted
      ? {
          ...base.objects,
          columns: { allow: [], exclude: ['hidden*'] },
          tables: { allow: [], exclude: ['private*'] },
        }
      : base.objects,
  });
}
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-explorer-'));
  const file = join(home, 'test.sqlite');
  db = new DatabaseSync(file);
  db.exec(`CREATE TABLE private_records(id integer primary key);
    CREATE TABLE users(id INTEGER PRIMARY KEY, hidden TEXT, password TEXT DEFAULT 'sensitive_default', UNIQUE(id, hidden));
    CREATE TABLE items(owner INTEGER REFERENCES users(id), hidden_id INTEGER REFERENCES private_records, other INTEGER,
      FOREIGN KEY(owner, other) REFERENCES users(id,hidden));
    CREATE INDEX by_owner ON items(owner);
    CREATE INDEX excluded ON items(owner,hidden_id);
    CREATE VIEW opaque AS SELECT * FROM users;`);
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
  permissions(1);
  const draft = newConnection('sqlite');
  id = draft.id;
  await service.connections.saveConnection(
    {
      ...draft,
      ...parseFields({ type: 'sqlite', file }, {}),
      name: 'Sample',
      enabled: true,
      policyId: 'sample',
    },
    0
  );
});
afterEach(async () => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  await service.close();
  runtime.close();
  db.close();
  rmSync(home, { force: true, recursive: true });
});

test('schema and MCP filter entire composite keys, both ends of relationships, marks and change summaries before caching', async () => {
  const first = await service.visibleSchema(id, false);
  expect(first.indexes).toEqual([
    expect.objectContaining({ name: 'by_owner', columns: ['owner'] }),
  ]);
  expect(first.keys).toEqual([expect.objectContaining({ kind: 'primary', columns: ['id'] })]);
  expect(first.relationships).toEqual([
    expect.objectContaining({
      table: 'items',
      columns: ['owner'],
      references: { schema: 'main', table: 'users', columns: ['id'] },
    }),
  ]);
  expect(first.redactions).toEqual([
    { schema: 'main', table: 'users', column: 'password', action: 'mask' },
  ]);
  expect(first.changes).toEqual([]);
  db.exec(
    'ALTER TABLE users ADD COLUMN hidden_new TEXT; ALTER TABLE users ADD COLUMN region TEXT; DROP INDEX by_owner'
  );
  const refreshed = await service.tool(session, 'sql_refresh_schema', { database: id });
  expect(refreshed.isError).toBeFalsy();
  const next = JSON.parse(refreshed.content[0].text);
  expect(JSON.stringify(next.changes)).toMatch(/region/);
  expect(JSON.stringify(next.changes)).toMatch(/by_owner/);
  const focused = await service.tool(session, 'sql_get_schema', { database: id, table: 'users' });
  expect(JSON.stringify(focused)).not.toMatch(/items|by_owner/);
  expect(JSON.stringify([first, refreshed, focused, runtime.stores.cache.entries()])).not.toMatch(
    /opaque|private_records|hidden|excluded|sensitive_default/
  );
  expect(readdirSync(home)).not.toContain('.argos');
});

test('expiry causes a refresh on use, never periodic work, and explicit clear drops the saved snapshot', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  service.schemas.configure(id, 2);
  const first = await service.visibleSchema(id, false);
  db.exec('CREATE TABLE later(id INTEGER)');
  const read = jest.spyOn(SQLiteAdapter.prototype, 'executeQuery');
  jest.advanceTimersByTime(1999);
  expect((await service.visibleSchema(id, false)).tables).toEqual(first.tables);
  jest.advanceTimersByTime(600000);
  expect(read).not.toHaveBeenCalled();
  const next = await service.visibleSchema(id, false);
  expect(next.stale).toBe(false);
  expect(next.refreshedAt).toBe(first.refreshedAt + 601999);
  expect(JSON.stringify(next.tables)).toContain('later');
  service.clearCache(id);
  expect(runtime.stores.cache.entries()).toEqual([]);
  db.exec('DROP TABLE later');
  expect(JSON.stringify(await service.visibleSchema(id, false))).not.toContain('later');
});

test('offline snapshots survive restart and refilter when exclusions change, including prior changes', async () => {
  permissions(2, 'allow', false);
  await service.visibleSchema(id, false);
  db.exec('ALTER TABLE items ADD COLUMN hidden_later TEXT');
  const live = await service.visibleSchema(id, true);
  expect(JSON.stringify(live.changes)).toContain('hidden_later');
  await service.close();
  runtime.close();
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
  permissions(3);
  const dial = jest
    .spyOn(SQLiteAdapter.prototype, 'connect')
    .mockRejectedValue(Error('private_driver'));
  const offlineView = await service.visibleSchema(id, false, { offline: true });
  expect(offlineView.stale).toBe(true);
  expect(dial).not.toHaveBeenCalled();
  expect(offlineView.refreshedAt).toBe(live.refreshedAt);
  expect(JSON.stringify(offlineView)).not.toMatch(/hidden|excluded|private_|opaque/);
  const fallback = await service.visibleSchema(id, true);
  expect(fallback.stale).toBe(true);
  expect(JSON.stringify(fallback)).not.toMatch(/hidden|excluded|private_|opaque/);
  expect(JSON.stringify(runtime.stores.cache.entries())).not.toMatch(
    /hidden|excluded|private_|opaque/
  );
  expect(
    (await service.tool(session, 'sql_query', { database: id, query: 'SELECT id FROM users' }))
      .isError
  ).toBe(true);
  permissions(4, 'deny');
  await expect(service.visibleSchema(id, false, { offline: true })).rejects.toThrow();
  expect((await service.tool(session, 'sql_get_schema', { database: id })).isError).toBe(true);
});

test('cached schema still requires one approval and is revoked before a decision', async () => {
  await service.visibleSchema(id, false);
  permissions(2, 'approve');
  const result = service.tool(session, 'sql_get_schema', { database: id });
  expect(service.approvals.list()).toHaveLength(1);
  service.connections.setEnabled(id, false, service.connections.revision());
  expect((await result).isError).toBe(true);
  expect(runtime.stores.cache.entries()).toEqual([]);
});

test('PostgreSQL excludes only the literal pg_ prefix and accepts a pgdata namespace', async () => {
  db.exec(`ATTACH ':memory:' AS pg_catalog;
    CREATE TABLE pg_catalog.pg_class(oid,relname,relkind,relpersistence,relrowsecurity,relhassubclass,relhasrules,relnamespace);
    CREATE TABLE pg_catalog.pg_attribute(attrelid,attnum,attisdropped,attgenerated,attname,atttypid,atttypmod,attnotnull);
    CREATE TABLE pg_catalog.pg_namespace(oid,nspname);
    INSERT INTO pg_catalog.pg_class VALUES (2,'sample','r','p',0,0,0,1);
    INSERT INTO pg_catalog.pg_attribute VALUES(2,1,0,'','id',23,-1,1);
    INSERT INTO pg_catalog.pg_namespace VALUES(1,'pgdata'),(1,'pg_toast');`);
  db.function('pg_table_is_visible', { varargs: true }, () => 1);
  db.function('format_type', { varargs: true }, () => 'integer');
  db.function('current_schema', () => 'pgdata');
  db.function('has_table_privilege', { varargs: true }, () => 1);
  const q = service.execution.prepare(id, {
    session: 'sample',
    client: 'MCP',
    path: 'discovery',
    statements: [],
  });
  const data = await catalog({ ...q.target, adapter: 'postgresql' }, async (sql) => {
    const rows = db.prepare(sql.replace(/pg_catalog\.(?=\w+\()/g, '')).all();
    return { rows, fields: [], execution_time_ms: 0, rowCount: rows.length, truncated: false };
  });
  expect(data.tables.map((t) => t.schema)).toEqual(['pgdata']);
});

test('private schema screen searches visible edges and marks, paginates, and drops a revoked view', async () => {
  for (let n = 0; n < 75; n++) db.exec('CREATE TABLE extra' + n + '(id INTEGER)');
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
      : join(home, 'local.sock');
  const server = createServer((socket) => serve(socket, 'owner', route, () => undefined));
  server.listen(path);
  await once(server, 'listening');
  const client = await handshake(createConnection(path));
  const read = (operation: string, input: unknown) =>
    request(client, 'management.read', { operation, input }) as Promise<Menu>;
  const choose = (page: Menu, label: string, value?: string) =>
    read('choose', { key: page.items.find((i) => i.label.startsWith(label))!.key, value });
  try {
    await expect(read('menu', 'schema')).rejects.toThrow();
    await interactive(client, 'setup', { mode: 'standard', idleMs: 60000 }, async () => ({}));
    const homePage = await choose(await read('menu', 'home'), 'Schema');
    const selection = await choose(homePage, 'Sample');
    const change = await choose(selection, 'Refresh interval', '123');
    expect(service.schemas.interval(id)).toBe(60);
    const key = change.items.find((item) => item.confirm)!.key;
    const updated = (await interactive(client, 'apply', { key }, async () => ({}))) as Menu;
    expect(service.schemas.interval(id)).toBe(123);
    const page = await choose(updated, 'Browse');
    expect(page.guarded).toBe(true);
    const next = await choose(page, 'Next');
    expect(next.items.some((i) => i.label.includes('extra'))).toBe(true);
    const search = await choose(next, 'Search', 'BY_OWNER');
    expect(JSON.stringify(search)).toContain('by_owner');
    const edge = await choose(search, 'Search', 'users');
    expect(JSON.stringify(edge)).toMatch(/items.*owner/);
    expect(JSON.stringify(edge)).toMatch(/password.*mask/);
    const denied = await choose(edge, 'Search', 'hidden');
    expect(JSON.stringify(denied)).not.toMatch(/hidden_id|excluded|private_records/);
    expect(denied.hint).toMatch(/0 matches/);
    const offline = await choose(await choose(await read('menu', 'schema'), 'Sample'), 'Offline');
    expect(offline.title).toMatch(/stale/i);
    service.clearCache(id);
    expect(await request(client, 'management.status', null)).toMatchObject({ staleMenu: true });
  } finally {
    client.close();
    manager.close();
    server.close();
    await once(server, 'close');
  }
});

test('the explorer leaves its own approval queue reachable and does not resubmit on Open', async () => {
  permissions(2, 'approve');
  const signal = new AbortController().signal;
  const controller = managementController(runtime, service, signal);
  const read = (operation: string, input: unknown) =>
    controller.read(operation, input, signal) as Promise<Menu>;
  const choose = (page: Menu, label: string) =>
    read('choose', { key: page.items.find((i) => i.label.startsWith(label))!.key });
  const waiting = await choose(await choose(await read('menu', 'schema'), 'Sample'), 'Browse');
  const again = await choose(waiting, 'Open approved');
  expect(service.approvals.list()).toHaveLength(1);
  const [{ id: pending }] = service.approvals.list();
  const review = (await controller
    .prepare('approval-inspect', { id: pending, width: 110, height: 40 })
    .run(signal, {})) as { token: string };
  await controller
    .prepare('approval-approve', { id: pending, token: review.token })
    .run(signal, {});
  for (let i = 0; i < 100 && !runtime.stores.cache.entries().length; i++)
    await new Promise((r) => setTimeout(r, 5));
  const result = await choose(again, 'Open approved');
  expect(JSON.stringify(result)).toContain('by_owner');
  expect(service.approvals.list()).toEqual([]);
  const cancel = await choose(await choose(await read('menu', 'schema'), 'Sample'), 'Offline');
  await choose(cancel, 'Back');
  expect(service.approvals.list()).toEqual([]);
});

test('an active search and pending MCP response lose access when the policy changes', async () => {
  permissions(2, 'allow', false);
  const controller = managementController(runtime, service, session.signal);
  const read = (operation: string, input: unknown) =>
    controller.read(operation, input, session.signal) as Promise<Menu>;
  const choose = (page: Menu, label: string, value?: string) =>
    read('choose', {
      key: page.items.find((i) => i.label.startsWith(label))!.key,
      ...(value === undefined ? {} : { value }),
    });
  const result = await choose(await choose(await read('menu', 'schema'), 'Sample'), 'Browse');
  expect(JSON.stringify(result)).toContain('hidden_id');
  const guards: AbortSignal[] = [];
  const mcp = await service.tool(
    { ...session, guardResponse: (guard) => guards.push(guard) },
    'sql_get_schema',
    { database: id }
  );
  expect(JSON.stringify(mcp)).toContain('hidden_id');
  permissions(3);
  await expect(choose(result, 'Search', 'hidden')).rejects.toThrow();
  service.invalidate([id]);
  expect(guards.some((guard) => guard.aborted)).toBe(true);
});

test('column types and nullability are searchable, without defaults or opaque expression indexes', async () => {
  db.exec(
    "ALTER TABLE users ADD COLUMN state TEXT NOT NULL DEFAULT 'private_state'; CREATE INDEX expression ON users(lower(hidden)); CREATE INDEX partial_idx ON users(id) WHERE hidden IS NOT NULL"
  );
  const schema = await service.visibleSchema(id, false);
  expect(schema.columnInfo).toContainEqual({
    schema: 'main',
    table: 'users',
    column: 'state',
    type: 'TEXT',
    nullable: false,
  });
  expect(JSON.stringify([schema, runtime.stores.cache.entries()])).not.toMatch(
    /hidden|private_state|expression|partial_idx/
  );
});

test('manual cache clearing fences an in-flight refresh and cannot be undone by stale fallback', async () => {
  await service.visibleSchema(id, false);
  const original = SQLiteAdapter.prototype.executeQuery;
  jest.spyOn(SQLiteAdapter.prototype, 'executeQuery').mockImplementationOnce(async function (
    this: SQLiteAdapter,
    ...args
  ) {
    const rows = await original.apply(this, args);
    service.clearCache(id);
    return rows;
  });
  await expect(service.visibleSchema(id, true)).rejects.toThrow();
  expect(runtime.stores.cache.entries()).toEqual([]);
});

test('an oversized schema still fits the explorer and directs MCP clients to request one table', async () => {
  const col = 'c'.repeat(1000);
  db.exec(
    'CREATE TABLE huge(' + Array.from({ length: 1050 }, (_, i) => col + i + ' TEXT').join(',') + ')'
  );
  const result = await service.tool(session, 'sql_get_schema', { database: id });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toMatch(/table/);
  const subset = await service.tool(session, 'sql_get_schema', { database: id, table: 'users' });
  expect(subset.isError).toBe(false);
  expect(JSON.stringify(subset)).not.toContain(col);
  const controller = managementController(runtime, service, session.signal);
  const read = (operation: string, input: unknown) =>
    controller.read(operation, input, session.signal) as Promise<Menu>;
  const choose = (page: Menu, label: string, value?: string) =>
    read('choose', {
      key: page.items.find((i) => i.label.startsWith(label))!.key,
      ...(value === undefined ? {} : { value }),
    });
  const view = await choose(await choose(await read('menu', 'schema'), 'Sample'), 'Browse');
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThan(1048576);
  const last = await choose(view, 'Search', '1049');
  expect(last.hint).toMatch(/1 matches/);
  const detail = await choose(last, 'column main.huge');
  expect(JSON.stringify(detail)).toMatch(/1049/);
});

test('failed manual refresh cannot quietly mark the same snapshot current on the next browse', async () => {
  const first = await service.visibleSchema(id, false);
  jest.spyOn(SQLiteAdapter.prototype, 'executeQuery').mockRejectedValue(Error('private_driver'));
  expect((await service.visibleSchema(id, true)).stale).toBe(true);
  const reopened = await service.visibleSchema(id, false);
  expect(reopened.refreshedAt).toBe(first.refreshedAt);
  expect(reopened.stale).toBe(true);
});

test('SQLite INTEGER PRIMARY KEY identifies a non-null row even without a declared NOT NULL', async () => {
  const schema = await service.visibleSchema(id, false);
  expect(schema.columnInfo.find((c) => c.table === 'users' && c.column === 'id')?.nullable).toBe(
    false
  );
});

test.each(['postgresql', 'mssql'] as const)(
  '%s index INCLUDE columns are dependencies, not part of a unique key',
  async (adapter) => {
    const q = service.execution.prepare(id, {
      session: 'example',
      client: 'MCP',
      path: 'discovery',
      statements: [],
    });
    const base = { ns: 'dbo', rel: 'items' };
    const index = { ...base, kind: 'unique', label: 'idx' };
    const fixture = [
      ['id', 'other'].map((col) => ({ ...base, kind: 'table', col })),
      [
        { ...index, col: 'id', included: 0 },
        { ...index, col: 'other', included: 1 },
      ],
    ];
    const schema = await inspectStructure({ ...q.target, adapter }, async () => {
      const rows = fixture.shift()!;
      return { rows, fields: [], execution_time_ms: 0, rowCount: rows.length, truncated: false };
    });
    expect(schema.keys[0].columns).toEqual(['id']);
    expect(schema.indexes[0]).toMatchObject({ columns: ['id'], included: ['other'] });
  }
);

test('SQLite mixed-case references use catalog spelling in MCP and search, preserving target exclusions', async () => {
  db.exec(`CREATE TABLE Links (
    UserId INTEGER, Fallback INTEGER REFERENCES USERS, Protected INTEGER REFERENCES Private_Records(ID),
    Other INTEGER, FOREIGN KEY (userid) REFERENCES Users(ID),
    FOREIGN KEY (USERID, OTHER) REFERENCES USERS(Id, Hidden)
  )`);
  const result = await service.tool(session, 'sql_get_schema', { database: id, table: 'Links' });
  expect(result.isError).toBe(false);
  const links = JSON.parse(result.content[0].text).relationships;
  expect(links).toHaveLength(2);
  for (const column of ['UserId', 'Fallback']) {
    expect(links).toContainEqual({
      schema: 'main',
      table: 'Links',
      columns: [column],
      references: { schema: 'main', table: 'users', columns: ['id'] },
    });
  }
  const controller = managementController(runtime, service, session.signal);
  const read = (operation: string, input: unknown) =>
    controller.read(operation, input, session.signal) as Promise<Menu>;
  const choose = (page: Menu, label: string, value?: string) =>
    read('choose', {
      key: page.items.find((i) => i.label.startsWith(label))!.key,
      ...(value === undefined ? {} : { value }),
    });
  const page = await choose(await choose(await read('menu', 'schema'), 'Sample'), 'Offline');
  const search = await choose(page, 'Search', 'foreign key');
  expect(search.items.map((i) => i.label)).toContain(
    'foreign key · main.Links (UserId) → main.users (id)'
  );
  expect(JSON.stringify([search, result, runtime.stores.cache.entries()])).not.toMatch(
    /hidden|private_records/i
  );
});

test('SQLite mixed-case references keep distinct non-ASCII identifiers separate', async () => {
  permissions(2, 'allow', false);
  db.exec(`CREATE TABLE "Åbc"("Éd" INTEGER PRIMARY KEY);
    CREATE TABLE "åbc"("éd" INTEGER PRIMARY KEY);
    CREATE TABLE link_unicode(v INTEGER REFERENCES "ÅBC"("ÉD"))`);
  const view = await service.visibleSchema(id, false);
  expect(view.relationships.find((r) => r.table === 'link_unicode')?.references).toEqual({
    schema: 'main',
    table: 'Åbc',
    columns: ['Éd'],
  });
});
