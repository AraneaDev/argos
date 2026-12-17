import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRuntime } from '../../../src/service/runtime.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { newConnection, parseFields } from '../../../src/management/connections.js';
import { managementController } from '../../../src/management/controller.js';
import { previewExport, previewRestore } from '../../../src/management/export.js';
import { createManagement } from '../../../src/policy/session.js';
import { loadProfile, queryRequest } from '../../../src/policy/evaluate.js';
import {
  sanitizeSql,
  publicStatement,
  type RedactionProfile,
} from '../../../src/policy/disclosure.js';
import { publicDriverError, sanitizeMessage } from '../../../src/utils/error-handler.js';
import { Logger } from '../../../src/utils/logger.js';
import type { Menu } from '../../../src/ui/menu.js';
import type { Challenge } from '../../../src/ui/security.js';

const canary = 'private-2064',
  password = 'synthetic-management';
let home: string,
  runtime: Awaited<ReturnType<typeof openRuntime>>,
  service: ReturnType<typeof createDiagnostics>,
  manager: ReturnType<typeof createManagement>,
  owner: AbortController;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-disclosure-'));
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
  manager = createManagement(runtime, (signal) => managementController(runtime, service, signal));
  owner = new AbortController();
});
afterEach(async () => {
  jest.restoreAllMocks();
  manager.close();
  await service.close();
  runtime.close();
  rmSync(home, { recursive: true, force: true });
});
async function save(redactionId = 'secrets', allowReveal = false, legacy = '') {
  const draft = newConnection('sqlite');
  const settings = parseFields(
    {
      type: 'sqlite',
      file: ':memory:',
      ...(legacy && { redaction_enabled: 'true', redaction_rules: legacy }),
    },
    {}
  );
  const m = service.connections;
  await m.saveConnection(
    { ...draft, ...settings, enabled: true, name: draft.id, redactionId, allowReveal },
    m.revision()
  );
  return m.execution(draft.id);
}
function profile(data: Partial<RedactionProfile>) {
  runtime.stores.config.set('redaction:custom', {
    id: 'custom',
    revision: 1,
    name: 'Custom',
    allow: null,
    rules: [],
    ...data,
  });
}
function route(op: string, input: unknown) {
  return manager.route(
    {
      channel: 'local',
      signal: new AbortController().signal,
      disconnected: owner.signal,
      id: 'a',
      requestId: 'b',
    },
    'management.' + op,
    input
  );
}
async function prepare(operation: string, input: unknown) {
  return (await route('prepare', { operation, input })) as Challenge;
}
const confirm = (c: Challenge, answers = {}) =>
  route('confirm', { id: c.id, confirmed: true, ...answers });
async function setup(mode = 'protected') {
  await confirm(
    await prepare('setup', { mode, idleMs: 60000 }),
    mode === 'standard' ? {} : { newPassword: password }
  );
}
function live(id: string, origin = owner.signal) {
  let key = '';
  const result = service.disclosure.protectResult(id, [{ password: canary, visible: 1 }], {
    revision: service.connections.get(id).revision,
    origin,
    live: (id) => {
      key = id;
    },
  });
  return { key, result };
}
test('None, Secrets, Personal data and Strict project only public rows and label each transformation', async () => {
  const { protectResult } = service.disclosure;
  const rows = [{ id: 2, password: canary, Email: 'test@example.com' }];
  expect(protectResult((await save('none')).id, rows)).toEqual({ rows, transformed: [] });
  const secret = protectResult((await save()).id, rows);
  expect(secret.rows).toEqual([{ id: 2, password: '[REDACTED]', Email: 'test@example.com' }]);
  expect(secret.transformed).toEqual([{ label: 'password', action: 'mask' }]);
  const personal = protectResult((await save('personal')).id, rows);
  expect(JSON.stringify(personal)).not.toContain('test@example.com');
  expect(JSON.stringify(personal)).not.toContain(canary);
  expect(protectResult((await save('strict')).id, rows).rows).toEqual([{}]);
  expect(rows[0].password).toBe(canary);
  await expect(save('missing')).rejects.toThrow();
});
test('custom rules mask short values, replace, remove and use keyed connection-specific pseudonyms', async () => {
  profile({
    rules: [
      { pattern: 'phone*', action: 'last', count: 4 },
      { pattern: 'n?me', action: 'partial' },
      { pattern: 'secret', action: 'replace', text: 'hidden' },
      { pattern: 'del', action: 'remove' },
      { pattern: 'uid', action: 'pseudonym' },
    ],
  });
  const { id } = await save('custom');
  const other = await save('custom');
  const rows = [
    { phone_nr: '123456789', phone: 1234, name: 'Alice', secret: canary, del: canary, uid: canary },
  ];
  const get = (id: string) => service.disclosure.protectResult(id, rows).rows[0];
  const row = get(id);
  expect(row).toEqual({
    phone_nr: '***6789',
    phone: '[REDACTED]',
    name: 'A***e',
    secret: 'hidden',
    uid: expect.any(String),
  });
  expect(JSON.stringify(row)).not.toContain(canary);
  expect(get(id).uid).toBe(row.uid);
  expect(get(other.id).uid).not.toBe(row.uid);
});
test('protects aliases, computed outputs, strict allowlists, legacy rules and SQL-derived labels', async () => {
  const { protectResult } = service.disclosure;
  const { id } = await save('none', false, 'private:replace:HIDDEN');
  expect(protectResult(id, [{ private: canary }]).rows).toEqual([{ private: 'HIDDEN' }]);
  expect(
    JSON.stringify(protectResult(id, [{ x: canary }], { sql: 'SELECT upper(private) AS x FROM t' }))
  ).not.toContain(canary);
  const a = await save();
  const columns = [{ label: 'clean', sources: ['password'] }];
  expect(JSON.stringify(protectResult(a.id, [{ clean: canary }], { columns }))).not.toContain(
    canary
  );
  expect(JSON.stringify(protectResult(a.id, [{ ["'" + canary + "'"]: 1 }]))).not.toContain(canary);
  profile({ allow: ['id'] });
  const b = await save('custom');
  expect(
    protectResult(b.id, [{ id: 1, name: canary }], { sql: 'SELECT id, name FROM users' }).rows
  ).toEqual([{ id: 1 }]);
  for (const sql of [
    'SELECT private AS id FROM t',
    'SELECT upper(private) id FROM t',
    'WITH a AS (SELECT private AS id FROM t) SELECT id FROM a',
  ])
    expect(protectResult(b.id, [{ id: canary }], { sql }).rows).toEqual([{}]);
  expect(() => protectResult(b.id, [], { revision: 0 })).toThrow();
});
test('SQL, binds, driver errors, nested logs, copy, export and audit never include masked input', async () => {
  const stmt = {
    sql: "SELECT * FROM users WHERE email = '" + canary + "' /*" + canary + '*/ AND id = 321',
    parameters: [canary],
  };
  expect(sanitizeSql(stmt.sql, 'sqlite')).toBe('SELECT * FROM users WHERE email = ? AND id = ?');
  // The statement keeps its own spacing and lines; a comment between tokens becomes a space.
  expect(
    sanitizeSql(
      'SELECT user_email, tour_version\n  FROM dbo.user_onboarding\n WHERE id=4 /* x */ ORDER BY completed_at DESC;',
      'mssql'
    )
  ).toBe(
    'SELECT user_email, tour_version\n  FROM dbo.user_onboarding\n WHERE id=? ORDER BY completed_at DESC'
  );
  for (const sql of [
    "SELECT 'unclosed",
    'SELECT $x$' + canary + '$x$',
    'SELECT 1; SELECT 2',
    'SELECT "' + canary + '"',
  ])
    expect(sanitizeSql(sql, 'postgresql')).toBeNull();
  const driver = new Error('duplicate ' + canary);
  const logFile = join(home, 'check.log');
  const logger = new Logger({ logFile, enableConsole: false });
  await logger.initialize();
  logger.error('Query failed', driver);
  logger.info("password='secret " + canary + "'", {
    nested: { ...stmt, rows: [{ a: canary }], error: driver.message },
  });
  await logger.cleanup();
  const row = await save('personal', true);
  await setup();
  const { key, result } = live(row.id);
  const challenge = await prepare('reveal', key);
  await confirm(challenge, { password });
  const publicArtifacts = [
    publicStatement(stmt, 'sqlite'),
    publicDriverError(driver),
    JSON.stringify(result.rows),
    structuredClone(result),
    previewExport(service.connections),
    challenge,
    runtime.stores.config.entries('audit:'),
    readFileSync(logFile, 'utf8'),
  ];
  expect(JSON.stringify(publicArtifacts)).not.toContain(canary);
  for (const op of ['copy', 'export', 'reveal'])
    await expect(route('read', { operation: op, input: key })).rejects.toThrow();
});
test('reveal needs live origin, opt-in and fresh authentication, audits and consumes the original only once', async () => {
  const row = await save('secrets', true);
  expect(live(row.id).key).toBe('');
  await setup();
  expect(live((await save()).id).key).toBe('');
  expect(service.connections.duplicate(row.id).allowReveal).toBe(false);
  const { key, result } = live(row.id);
  expect(key).not.toBe('');
  expect(JSON.stringify(result)).not.toContain(key);
  await expect(confirm(await prepare('reveal', key), {})).rejects.toThrow();
  const c = await prepare('reveal', key);
  expect(c.fields).toEqual(['password']);
  expect(JSON.stringify(c)).not.toContain(canary);
  const out = await confirm(c, { password });
  expect(out).toMatchObject({ cells: [{ row: 0, label: 'password', value: canary }] });
  expect(JSON.stringify(out)).not.toContain('visible');
  await expect(prepare('reveal', key)).rejects.toThrow();
  expect(runtime.stores.config.entries('audit:').map(([, v]) => v)).toEqual(
    expect.arrayContaining([expect.objectContaining({ action: 'reveal', decision: 'authorized' })])
  );
});
test('standard without a fresh challenge never retains originals', async () => {
  await setup('standard');
  const row = await save('secrets', true);
  expect(live(row.id).key).toBe('');
});
test('expiry, audit failure, origin exit, revocation and lock invalidate pending reveals', async () => {
  await setup();
  const row = await save('secrets', true);
  const first = live(row.id);
  const challenge = await prepare('reveal', first.key);
  jest.spyOn(runtime.stores.config, 'set').mockImplementationOnce(() => {
    throw Error('full');
  });
  await expect(confirm(challenge, { password })).rejects.toMatchObject({ code: 'audit' });
  const origin = new AbortController();
  const pending = await prepare('reveal', live(row.id, origin.signal).key);
  origin.abort();
  await expect(confirm(pending, { password })).rejects.toThrow();
  const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
  const expired = live(row.id);
  clock.mockReturnValue(31000);
  await expect(prepare('reveal', expired.key)).rejects.toThrow();
  clock.mockRestore();
  const locked = live(row.id);
  await route('lock', null);
  await expect(prepare('reveal', locked.key)).rejects.toThrow();
  await confirm(await prepare('login', null), { password });
  await expect(prepare('reveal', locked.key)).rejects.toThrow();
  const revoked = live(row.id);
  await service.connections.saveConnection(
    { ...row, allowReveal: false },
    service.connections.revision()
  );
  await expect(prepare('reveal', revoked.key)).rejects.toThrow();
});
test('masking an approval requires a distinct challenge and rechecks the connection revision', async () => {
  await setup();
  const { approval, prepareInput } = service.disclosure;
  const target = await save('secrets', true);
  const denied = await save();
  const make = (row: typeof target, field: string) =>
    queryRequest(row, loadProfile(runtime.stores.config, 'read-only'), {
      session: 'a',
      client: 'b',
      path: 'query',
      statements: [{ sql: 'SELECT * FROM t WHERE ' + field + ' = ?', parameters: [canary] }],
    });
  expect(approval(make(target, 'id'))).toBe('ordinary');
  expect(approval(make(denied, 'password'))).toBe('deny');
  const masked = make(target, 'password');
  expect(approval(masked)).toBe('reveal');
  const challenge = prepareInput(masked, () => masked.statements);
  expect(challenge.action).toBe('reveal');
  expect(JSON.stringify(challenge.review)).not.toContain(canary);
  await service.connections.saveConnection(
    { ...target, allowReveal: false },
    service.connections.revision()
  );
  await expect(Promise.resolve().then(() => challenge.run(owner.signal, {}))).rejects.toThrow();
});
function editorClient() {
  const controller = managementController(runtime, service, owner.signal);
  let menu: Menu;
  const key = (label: string) => {
    const item = menu.items.find((i) => i.label.startsWith(label));
    if (!item) throw Error('Missing ' + label + ' in ' + menu.items.map((i) => i.label));
    return item.key;
  };
  return {
    async open(target = 'redaction') {
      menu = (await controller.read('menu', target, owner.signal)) as Menu;
    },
    async choose(label: string, value?: string) {
      const id = key(label);
      menu = (await controller.read(
        'choose',
        value === undefined ? { key: id } : { key: id, value },
        owner.signal
      )) as Menu;
      return menu;
    },
    async save(label = 'Save profile') {
      const plan = controller.prepare('apply', { key: key(label) });
      menu = (await plan.run(owner.signal, {})) as Menu;
      return plan.review;
    },
  };
}
test('create from a template, edit rules and return from previews without losing a draft', async () => {
  const editor = editorClient();
  await editor.open();
  const templates = await editor.choose('Create profile');
  expect(templates.title).toBe('Choose a starting profile');
  await editor.choose('Secrets');
  const draft = await editor.choose('New profile name', 'Support');
  expect(draft.title).toContain('Support');
  expect(draft.hint).toContain('Unsaved');
  expect(draft.items[0].label).toMatch(/^Add rule/);
  const actions = await editor.choose('Add rule', '*phone*');
  expect(actions.hint).toContain('Choose');
  const updated = await editor.choose('Mask');
  expect(updated.items.map((i) => i.label)).toContain('Edit · *phone* · mask');
  await editor.choose('Edit · *phone*');
  await editor.choose('Last characters', '2');
  const sample = await editor.choose('Preview');
  expect(sample.items.map((i) => i.label)).toContain('phone · last · ***42');
  const detail = await editor.choose('phone ·');
  expect(detail.hint).toContain('***42');
  await editor.choose('Back');
  await editor.choose('Back');
  const leave = await editor.choose('Back');
  expect(leave.title).toContain('Unsaved');
  await editor.choose('Keep editing');
  expect(runtime.stores.config.entries('redaction:')).toHaveLength(0);
  expect(JSON.stringify(await editor.save())).toContain('*phone*');
  const saved = await editor.choose('Support');
  expect(saved.items.map((i) => i.label)).toContain('Edit · *phone* · last 2');
});
test('built-in profiles are read-only and opening a rule offers a copy', async () => {
  const editor = editorClient();
  await editor.open();
  const template = await editor.choose('Secrets');
  expect(template.hint).toContain('Read-only');
  expect(template.items.some((i) => i.confirm)).toBe(false);
  const rule = await editor.choose('*password*');
  expect(rule.title).toContain('*password*');
  const copy = await editor.choose('Duplicate', 'Test copy');
  expect(copy.hint).toContain('Unsaved');
  await editor.choose('Back');
  await editor.choose('Discard');
  expect(runtime.stores.config.entries('redaction:')).toHaveLength(0);
});
test('synthetic previews show accurate masking and clear values for punctuation in labels', async () => {
  const editor = editorClient();
  await editor.open();
  await editor.choose('Secrets');
  await editor.choose('Preview');
  const masked = await editor.choose('Try column name', 'api-key');
  expect(masked.items.map((item) => item.label)).toContain('api-key · mask · [REDACTED]');
  const clear = await editor.choose('Try column name', 'work.id');
  expect(clear.items.map((item) => item.label)).toContain('work.id · clear · Example0042');
  const { id } = await save();
  const result = service.disclosure.protectResult(id, [
    { 'api-key': canary, 'work.id': 'Example0042' },
  ]);
  expect(result).toEqual({
    rows: [{ '#1': '[REDACTED]', '#2': 'Example0042' }],
    transformed: [{ label: '#1', action: 'mask' }],
  });
});
test('shared editor clones, previews, assigns and revokes safely across clients', async () => {
  const a = editorClient(),
    b = editorClient();
  await a.open('home');
  await a.choose('Redaction profiles');
  await a.choose('Strict');
  await a.choose('Duplicate', 'Team');
  await a.choose('Allowed columns', 'id, phone');
  await a.choose('Add rule', 'phone');
  await a.choose('Last characters', '2');
  const preview = await a.choose('Preview');
  expect(JSON.stringify(preview)).toContain('***42');
  expect(runtime.stores.config.entries('redaction:')).toHaveLength(0);
  await a.choose('Back');
  expect(JSON.stringify(await a.save())).toContain('phone');
  const row = await save();
  await a.open('edit:' + row.id + ':' + row.revision);
  await a.choose('Redaction profile');
  await a.choose('Team');
  await a.choose('Allow temporary reveal');
  // The editor presents a Yes/No choice for temporary reveal.
  await a.choose('Yes');
  expect(JSON.stringify(await a.save('Save offline'))).toContain('Team');
  const saved = service.connections.execution(row.id);
  expect(saved.allowReveal).toBe(true);
  const protect = () =>
    service.disclosure.protectResult(row.id, [{ id: 1, phone: '12342', name: canary }]);
  expect(protect().rows).toEqual([{ id: 1, phone: '***42' }]);
  const signal = service.watch(row.id, saved.revision);
  const cache = 'connection:' + row.id + ':results';
  runtime.stores.cache.set(cache, 1);
  await b.open();
  await b.choose('Team');
  await b.choose('Allowed columns', 'id');
  await a.open();
  const [, review] = await Promise.all([a.choose('Team'), b.save()]);
  expect(JSON.stringify(review)).toMatch(/delete.*history.*pins.*drafts/i);
  expect(signal.aborted).toBe(true);
  expect(runtime.stores.cache.get(cache)).toBeUndefined();
  await a.choose('Name', 'Renamed');
  await expect(a.save()).rejects.toMatchObject({ code: 'stale' });
  expect(protect().rows).toEqual([{ id: 1 }]);
});
test('computed values and nested driver data cannot expose a protected source', async () => {
  const { id } = await save();
  const { protectResult } = service.disclosure;
  profile({ rules: [{ pattern: 'hidden', action: 'remove' }] });
  const hidden = await save('custom');
  expect(
    protectResult(hidden.id, [{ x: canary, id: 2 }], { sql: 'SELECT hidden AS x, id FROM t' }).rows
  ).toEqual([{ id: 2 }]);
  const legacy = await save('none', false, 'private:full_mask');
  const cases = [
    protectResult(legacy.id, [{ ['x + private']: canary }], { sql: 'SELECT x + private FROM t' }),
    protectResult(id, [{ ['x + password']: canary }], { sql: 'SELECT x + password FROM t' }),
    protectResult(id, [{ alias: canary }], { sql: 'SELECT password "alias" FROM t' }),
    protectResult(id, [{ label: canary }], { sql: 'SELECT password AS label FROM t' }),
    protectResult(id, [{ label: canary }], { sql: 'SELECT password AS "label" FROM t' }),
    protectResult(id, [{ payload: { items: [{ password: canary }] } }]),
  ];
  for (const item of cases) expect(JSON.stringify(item)).not.toContain(canary);
});
test('originals are bounded by byte size and count and dropped on shutdown', async () => {
  await setup();
  const { id, revision } = await save('secrets', true);
  const keys: string[] = [];
  const context = { revision, origin: owner.signal, live: (key: string) => keys.push(key) };
  service.disclosure.protectResult(id, [{ password: '☕'.repeat(30000) }], context);
  service.disclosure.protectResult(id, [{ clear: 'public' }], context);
  expect(keys).toEqual([]);
  for (let i = 0; i < 17; i++)
    service.disclosure.protectResult(id, [{ password: canary }], {
      ...context,
      origin: new AbortController().signal,
    });
  expect(keys).toHaveLength(17);
  await expect(prepare('reveal', keys[0])).rejects.toThrow();
  expect((await prepare('reveal', keys[1])).action).toBe('reveal');
  await service.close();
  await expect(prepare('reveal', keys[1])).rejects.toThrow();
  expect(() => service.disclosure.protectResult(id, [])).toThrow();
});
test('restoring and enabling connections shows the actual opt-in state during review', async () => {
  const row = await save('secrets', true);
  const connections = service.connections;
  const bundle = previewRestore(connections, previewExport(connections));
  expect(bundle.connections[0].allowReveal).toBe(false);
  expect(connections.reviewGroup(undefined, 'enable').members[0]).toMatchObject({
    id: row.id,
    redactionId: 'secrets',
    allowReveal: true,
  });
});
test('log and error messages consume escaped and doubled quotes and suppress ambiguous tails', async () => {
  const logFile = join(home, 'quoted.log');
  const logger = new Logger({ logFile, enableConsole: false });
  await logger.initialize();
  const messages = [
    "password='abc''" + canary + "' rejected",
    'passphrase="abc""' + canary + '" invalid',
    "secret='abc\\' " + canary + "' failed",
    'token="abc\\" ' + canary + '" failed',
    "pwd='abc " + canary,
    "password='abc'" + canary + "' rejected",
    "password='abc' '" + canary + "'",
    "password=abc' " + canary + "'",
  ];
  for (const message of messages) logger.info(message, { nested: { reason: message } });
  await logger.cleanup();
  const output = readFileSync(logFile, 'utf8');
  expect(output).not.toContain(canary);
  expect(output).toContain('password=[REDACTED] rejected');
  expect(output).toContain('passphrase=[REDACTED] invalid');
  expect(output).not.toContain('token=[REDACTED] failed');
  expect(messages.map(sanitizeMessage).join(' ')).not.toContain(canary);
});
test('adjacent credentials after an ambiguous backslash quote suppress the rest of the message', async () => {
  const messages = [
    "password='abc\\' password=' " + canary + "'",
    'password="abc\\" token=" ' + canary + '"',
  ];
  const logFile = join(home, 'adjacent.log');
  const logger = new Logger({ logFile, enableConsole: false });
  await logger.initialize();
  for (const message of messages) logger.warning(message, { reason: message });
  await logger.cleanup();
  const output = readFileSync(logFile, 'utf8');
  expect([output, ...messages.map(sanitizeMessage)].join(' ')).not.toContain(canary);
  for (const message of messages) expect(sanitizeMessage(message)).toBe('password=[REDACTED]');
  expect(sanitizeMessage("password='abc' token=' " + canary + "' rejected")).toBe(
    'password=[REDACTED] token=[REDACTED] rejected'
  );
});
