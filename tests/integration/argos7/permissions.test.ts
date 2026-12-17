import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newConnection } from '../../../src/management/connections.js';
import { managementController } from '../../../src/management/controller.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { openRuntime } from '../../../src/service/runtime.js';
import {
  builtins,
  evaluate,
  loadProfile,
  queryRequest,
  type PermissionProfile,
} from '../../../src/policy/evaluate.js';
import { filterObjects, type ObjectMetadata } from '../../../src/policy/objects.js';
import { adapterNames, type Menu } from '../../../src/ui/menu.js';

const [read, developer, unrestricted] = builtins;
const row = { ...newConnection('sqlite'), id: 'target', revision: 3, enabled: true, name: 'Demo' };
const input = { session: 'socket', client: 'demo', path: 'query' as const };
function request(profile: PermissionProfile, ...sql: string[]) {
  return queryRequest(
    { ...row, policyId: profile.id, config: { ...row.config, select_only: false } },
    profile,
    { ...input, path: sql.length > 1 ? 'batch' : 'query', statements: sql.map((sql) => ({ sql })) }
  );
}
test.each([
  ['SELECT COUNT(*) FROM users', 'allow', 'allow', 'allow'],
  ['INSERT INTO users (id) VALUES (42)', 'deny', 'allow', 'allow'],
  ['UPDATE users SET id = id + 1 WHERE id = 1', 'deny', 'allow', 'allow'],
  ['DELETE FROM users WHERE id = ?', 'deny', 'approve', 'allow'],
  ['CREATE TABLE users (id INT PRIMARY KEY, title TEXT)', 'deny', 'approve', 'allow'],
  ['ALTER TABLE users ADD COLUMN title TEXT', 'deny', 'approve', 'allow'],
  ['DROP TABLE users', 'deny', 'deny', 'allow'],
  ['TRUNCATE TABLE users', 'deny', 'deny', 'allow'],
  ['MYSTERY users', 'deny', 'deny', 'deny'],
  ['EXECUTE job', 'deny', 'deny', 'deny'],
  ['SELECT 1 UNION ALL SELECT 2', 'allow', 'allow', 'allow'],
  ['SELECT 1 SELECT 2', 'deny', 'deny', 'deny'],
  ['WITH x AS (SELECT 1)', 'deny', 'deny', 'deny'],
  ['SELECT 1; SELECT 2', 'deny', 'deny', 'deny'],
  ['UPDATE users SET id = 1 DELETE FROM users', 'deny', 'deny', 'deny'],
  ['INSERT OR REPLACE INTO users VALUES (1)', 'deny', 'deny', 'deny'],
  ['CREATE TRIGGER monitor AFTER UPDATE ON users BEGIN SELECT 1; END', 'deny', 'deny', 'deny'],
  ['SELECT 1 INTO users', 'deny', 'deny', 'deny'],
  ['WITH t AS (DELETE FROM users RETURNING id) SELECT * FROM t', 'deny', 'deny', 'deny'],
])('%s applies each built-in policy', (sql, ...decisions) => {
  expect(builtins.map((p) => evaluate(request(p, sql)))).toEqual(decisions);
});
test('batch denial wins over approval, analysis, select-only and complexity limits cannot be relaxed', () => {
  const mixedDeniedBatch = request(developer, 'DELETE FROM users', 'DROP TABLE users');
  expect(evaluate(mixedDeniedBatch)).toBe('deny');
  expect(evaluate(request(developer, 'SELECT 1', 'DELETE FROM users'))).toBe('approve');
  expect(evaluate(request(developer, 'DELETE FROM users', 'SELECT 1'))).toBe('approve');
  const write = request(unrestricted, 'DROP TABLE users');
  expect(evaluate({ ...write, path: 'analysis' })).toBe('deny');
  expect(evaluate({ ...write, target: { ...write.target, selectOnly: true } })).toBe('deny');
  expect(
    evaluate({
      ...write,
      target: { ...write.target, security: { ...row.security, max_query_length: 3 } },
    })
  ).toBe('deny');
  expect(evaluate({ ...write, target: { ...write.target, enabled: false } })).toBe('deny');
  expect(evaluate({ ...write, path: 'discovery' })).toBe('deny');
  expect(evaluate({ ...write, path: 'analysis' })).toBe('deny');
  expect(evaluate({ ...write, statements: [] })).toBe('deny');
  const batch = request(unrestricted, 'SELECT 1', 'SELECT 2');
  expect(
    evaluate({
      ...batch,
      target: { ...batch.target, extension: { ...row.extension, max_batch_size: 1 } },
    })
  ).toBe('deny');
});
test('writable connections cannot skip a required read-only role check', () => {
  const writable = {
    ...row,
    policyId: developer.id,
    config: { ...row.config, select_only: false, require_readonly_role: true },
  };
  const q = queryRequest(writable, developer, {
    ...input,
    statements: [{ sql: 'INSERT INTO users VALUES (1)' }],
  });
  expect(evaluate(q)).toBe('deny');
});
test('request isolates ordered parameters, options and nested policy state', () => {
  const parameters = [null, 1, false, 'one'];
  const options = { transactional: true };
  const q = queryRequest(row, read, {
    ...input,
    statements: [{ sql: 'SELECT ?,?,?,?', parameters }],
    options,
  });
  parameters[1] = 7;
  options.transactional = false;
  expect(q.statements[0].parameters).toEqual([null, 1, false, 'one']);
  expect(q.options.transactional).toBe(true);
  for (const node of [q, q.target.security, q.options, q.statements[0].parameters, q.profile.rules])
    expect(Object.isFrozen(node)).toBe(true);
  expect(() =>
    queryRequest(row, read, { ...input, statements: [{ sql: 'SELECT ?', parameters: [NaN] }] })
  ).toThrow();
});
const restricted: PermissionProfile = {
  ...unrestricted,
  id: 'custom',
  revision: 2,
  objects: {
    schemas: { allow: ['app*'], exclude: ['app_admin'] },
    tables: { allow: ['app*.user?', 'groups'], exclude: ['app_bad.*'] },
    columns: { allow: ['id', 'name', 'secret*'], exclude: ['*.users.secret*'] },
  },
};
const tables = [
  { schema: 'app', name: 'users', kind: 'table', columns: ['id', 'name', 'secret_hash'] },
  { schema: 'app', name: 'groups', kind: 'table', columns: ['id', 'name'] },
  { schema: 'app', name: 'other', kind: 'table', columns: ['name'] },
  { schema: 'app_admin', name: 'users', kind: 'table', columns: ['id'] },
  { schema: 'app_bad', name: 'users', kind: 'table', columns: ['id'] },
  { schema: 'app', name: 'userX', kind: 'view', columns: ['id'] },
] as const;
describe.each(adapterNames)('%s', (adapter) => {
  const metadata: ObjectMetadata = {
    targetId: row.id,
    revision: row.revision,
    adapter,
    defaultSchema: 'app',
    expiresAt: Date.now() + 60000,
    tables,
  };
  function query(sql: string, meta: ObjectMetadata | undefined = metadata) {
    return queryRequest(
      { ...row, config: { type: adapter, select_only: false }, policyId: restricted.id },
      restricted,
      { ...input, statements: [{ sql }] },
      meta
    );
  }
  test('discovery strips excluded metadata, non-base objects and extra fields', () => {
    const snapshot = [...tables, { ...tables[0], name: 'user1', notes: 'private' }];
    expect(filterObjects(restricted.objects, adapter, snapshot)).toEqual([
      { schema: 'app', name: 'users', kind: 'table', columns: ['id', 'name'] },
      tables[1],
      { schema: 'app', name: 'user1', kind: 'table', columns: ['id', 'name', 'secret_hash'] },
    ]);
    const discovery = { ...query('SELECT 1'), path: 'discovery' as const, statements: [] };
    expect(evaluate(discovery)).toBe('allow');
    expect(
      evaluate({
        ...discovery,
        profile: { ...restricted, rules: { ...restricted.rules, discovery: 'deny' } },
      })
    ).toBe('deny');
  });
  test('ordinary reads still work with the default read-only profile', () => {
    for (const sql of [
      "SELECT 'hello' AS greeting",
      'SELECT COUNT(*) FROM users WHERE id IN (SELECT id FROM groups)',
      'WITH x AS (SELECT id FROM users) SELECT * FROM x ORDER BY id',
      'SELECT u.* FROM users u JOIN groups g ON u.id = g.id',
    ]) {
      expect(
        evaluate(
          queryRequest({ ...row, config: { type: adapter, select_only: true } }, read, {
            ...input,
            statements: [{ sql }],
          })
        )
      ).toBe('allow');
    }
    for (const sql of [
      'SELECT opaque_routine(id) FROM users',
      'SELECT 1 /*! executable */',
      'SELECT pg_sleep(1)',
      'SELECT (SELECT danger())',
    ]) {
      expect(
        evaluate(
          queryRequest({ ...row, config: { type: adapter, select_only: true } }, read, {
            ...input,
            statements: [{ sql }],
          })
        )
      ).toBe('deny');
    }
  });
  test.each([
    ['SELECT id FROM users', 'allow'],
    ['SELECT u.id AS identity_id FROM app.users AS u WHERE u.name = ?', 'allow'],
    ['SELECT g.* FROM groups g', 'allow'],
    ['SELECT u.id, g.name FROM users u JOIN groups g ON u.id = g.id', 'allow'],
    ['SELECT id FROM users u JOIN groups g ON u.id = g.id', 'deny'],
    ['SELECT u.id FROM users u JOIN groups g ON u.secret_hash = g.name', 'deny'],
    ['SELECT secret_hash AS id FROM users', 'deny'],
    ['SELECT u.* FROM users u', 'deny'],
    ['SELECT id FROM users WHERE secret_hash = ?', 'deny'],
    ['SELECT name FROM users ORDER BY secret_hash', 'deny'],
    ['SELECT id FROM users WHERE id IN (SELECT id FROM other)', 'deny'],
    ['SELECT id FROM app_admin.users', 'deny'],
    ['SELECT id FROM app_bad.users', 'deny'],
    ['SELECT id FROM userX', 'deny'],
    ['SELECT opaque_routine(id) FROM users', 'deny'],
    ['CALL get_user()', 'deny'],
    ['DELETE FROM users', 'deny'],
  ])('verified references for %s', (sql, want) => expect(evaluate(query(sql))).toBe(want));
  test('metadata must be fresh, unambiguous and bound to this revision', () => {
    const sql = 'SELECT id FROM users';
    expect(evaluate({ ...query(sql), metadata: undefined })).toBe('deny');
    for (const changes of [
      { expiresAt: Date.now() - 1 },
      { targetId: 'other' },
      { revision: 4 },
      { defaultSchema: undefined },
      { tables: [...tables, tables[0]] },
    ]) {
      expect(evaluate(query(sql, { ...metadata, ...changes }))).toBe('deny');
    }
  });
  test('object rules also cover names that may resolve as boolean literals or whole rows', () => {
    const ambiguous = { ...metadata, tables: [{ ...tables[0], columns: ['id', 'true', 'false'] }] };
    expect(evaluate(query('SELECT id FROM users WHERE id = true', ambiguous))).toBe('deny');
    expect(evaluate(query('SELECT u FROM users u'))).toBe('deny');
    expect(evaluate({ ...query('SELECT id FROM users'), path: 'analysis' })).toBe('deny');
  });
  test('custom approvals cover explicit references and refuse unknown effects', () => {
    const q = query('SELECT id FROM users');
    const profile = { ...restricted, rules: { ...restricted.rules, read: 'approve' as const } };
    expect(evaluate({ ...q, profile })).toBe('approve');
    expect(evaluate({ ...query('SELECT * FROM users'), profile })).toBe('deny');
    expect(evaluate({ ...query('DELETE FROM users'), profile })).toBe('deny');
    expect(
      evaluate({
        ...q,
        profile: {
          ...profile,
          objects: { ...profile.objects, tables: { allow: ['app..users'], exclude: [] } },
        },
      })
    ).toBe('deny');
  });
  test('identifier syntax follows the adapter', () => {
    const sql =
      adapter === 'mysql'
        ? 'SELECT `id` FROM `users`'
        : adapter === 'mssql'
          ? 'SELECT [id] FROM [users]'
          : 'SELECT "id" FROM "users"';
    expect(evaluate(query(sql))).toBe('allow');
    if (adapter === 'postgresql') {
      expect(evaluate(query('SELECT ID FROM USERS'))).toBe('allow');
      expect(evaluate(query('SELECT "ID" FROM "users"'))).toBe('deny');
    }
  });
});
test('parameterized MySQL refuses ambiguous interpolation', () => {
  function sqlDecision(sql: string) {
    return evaluate(
      queryRequest({ ...row, config: { type: 'mysql', select_only: true } }, read, {
        ...input,
        statements: [{ sql, parameters: ['Ada'] }],
      })
    );
  }
  expect(sqlDecision('SELECT name FROM users WHERE name = ?')).toBe('allow');
  for (const sql of [
    'SELECT "private_literal" AS value FROM users WHERE name = ?',
    'SELECT ?? FROM users',
    "SELECT '?' FROM users",
    'SELECT /* ? */ name FROM users WHERE name = ?',
  ])
    expect(sqlDecision(sql)).toBe('deny');
});
test('confirmed menu creates, assigns and edits reusable profiles, invalidating affected watchers and caches', async () => {
  const home = mkdtempSync(join(tmpdir(), 'argos-permissions-'));
  const runtime = await openRuntime(home);
  const service = createDiagnostics(runtime);
  const { connections } = service;
  const signal = new AbortController().signal;
  const controller = managementController(runtime, service, signal);
  let page: Menu;
  const open = async () => (page = (await controller.read('menu', 'home', signal)) as Menu);
  function key(label: string) {
    const item = page.items.find((i) => i.label.startsWith(label));
    if (!item) throw Error('Missing ' + label + ' in ' + page.items.map((i) => i.label).join(', '));
    return item.key;
  }
  const choose = async (label: string, value?: string) =>
    (page = (await controller.read(
      'choose',
      value === undefined ? { key: key(label) } : { key: key(label), value },
      signal
    )) as Menu);
  async function apply(label: string, action: string, expected: string) {
    const plan = controller.prepare('apply', { key: key(label) });
    expect(plan.action).toBe(action);
    expect(JSON.stringify(plan.review)).toContain(expected);
    page = (await plan.run(signal, {})) as Menu;
    return JSON.stringify(plan.review);
  }
  try {
    await open();
    await choose('Permission profiles');
    await choose('Developer');
    await choose('Duplicate', 'Team');
    await choose('read ·');
    await choose('Require approval');
    await choose('Allow tables', 'users, groups');
    await choose('Exclude columns', 'secret*');
    expect(runtime.stores.config.entries('policy:')).toHaveLength(0);
    await apply('Save profile', 'policy', 'secret*');
    const [keyName] = runtime.stores.config.entries('policy:')[0];
    const profile = loadProfile(runtime.stores.config, keyName.slice(7));
    expect(profile.objects.tables.allow).toEqual(['users', 'groups']);
    expect(profile.rules.read).toBe('approve');
    expect(evaluate(request(profile, 'DELETE FROM users'))).toBe('deny');
    for (const [name, policy] of [
      ['A1', 'Team'],
      ['A2', 'Team'],
      ['A3', 'Developer'],
      ['A4', 'Unrestricted'],
    ]) {
      await open();
      await choose('New connection');
      await choose('sqlite');
      // The editor uses sentence-case labels and Yes/No choices.
      await choose('Name', name);
      await choose('File', ':memory:');
      await choose('Enabled');
      await choose('Yes');
      await choose('Permission profile');
      await choose(policy);
      await apply('Save offline', 'connection', policy === 'Team' ? 'base tables' : policy);
    }
    const rows = connections.list().sort((a, b) => a.name.localeCompare(b.name));
    expect(rows.map((r) => r.policyId)).toEqual([
      profile.id,
      profile.id,
      'developer',
      'unrestricted',
    ]);
    await expect(
      connections.saveConnection(
        {
          ...rows[2],
          config: { ...rows[2].config, select_only: false, require_readonly_role: true },
        },
        connections.revision()
      )
    ).rejects.toThrow(/read.only role/i);
    const watches = rows.map(({ id, revision }) => service.watch(id, revision));
    const cache = rows.map(({ id }) => 'connection:' + id + ':results');
    for (const k of cache) runtime.stores.cache.set(k, 1);
    await open();
    await choose('Permission profiles');
    await choose('Team');
    await choose('read ·');
    await choose('Deny');
    expect(await apply('Save profile', 'policy', 'A2')).toMatch(/delete.*history.*pins.*drafts/i);
    expect(watches.map((w) => w.aborted)).toEqual([true, true, false, false]);
    expect(cache.map((k) => runtime.stores.cache.get(k))).toEqual([undefined, undefined, 1, 1]);
    expect(connections.get(rows[0].id).revision).toBeGreaterThan(rows[0].revision);
    expect(loadProfile(runtime.stores.config, profile.id).rules.read).toBe('deny');
    await open();
    await choose('Permission profiles');
    await choose('Team');
    const stale = controller.prepare('apply', { key: key('Save profile') });
    connections.createGroup('Changed', connections.revision());
    await expect(stale.run(signal, {})).rejects.toThrow();
  } finally {
    await service.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('a concurrent revocation survives a later field change on a stale profile draft', async () => {
  const home = mkdtempSync(join(tmpdir(), 'argos-permission-race-'));
  const runtime = await openRuntime(home);
  const service = createDiagnostics(runtime);
  function client() {
    const signal = new AbortController().signal;
    const controller = managementController(runtime, service, signal);
    let menu: Menu;
    const key = (label: string) => menu.items.find((item) => item.label.startsWith(label))!.key;
    return {
      async open() {
        menu = (await controller.read('menu', 'policies', signal)) as Menu;
      },
      async choose(label: string, value?: string) {
        const input = value === undefined ? { key: key(label) } : { key: key(label), value };
        menu = (await controller.read('choose', input, signal)) as Menu;
      },
      async save() {
        const plan = controller.prepare('apply', { key: key('Save profile') });
        menu = (await plan.run(signal, {})) as Menu;
      },
    };
  }
  try {
    const first = client(),
      revoker = client();
    await first.open();
    await first.choose('New profile from Read-only', 'Shared');
    await first.save();
    const [keyName] = runtime.stores.config.entries('policy:')[0];
    await revoker.open();
    await revoker.choose('Shared');
    await revoker.choose('read ·');
    await revoker.choose('Deny');
    // A concurrent save can land between choosing a profile and displaying that page.
    await Promise.all([first.choose('Shared'), revoker.save()]);
    const revoked = loadProfile(runtime.stores.config, keyName.slice(7));
    expect(revoked.rules.read).toBe('deny');
    await first.choose('Name', 'Renamed');
    await expect(first.save()).rejects.toMatchObject({ code: 'stale' });
    expect(loadProfile(runtime.stores.config, revoked.id)).toEqual(revoked);
    expect(service.connections.revision()).toBe(revoked.revision);
  } finally {
    await service.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
