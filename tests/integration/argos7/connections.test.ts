import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRuntime } from '../../../src/service/runtime.js';
import { createConnections, newConnection } from '../../../src/management/connections.js';
import { previewExport, restoreExport } from '../../../src/management/export.js';
import { connectionForm } from '../../../src/ui/connections.js';
import { importForm } from '../../../src/ui/import.js';
import { createImporter } from '../../../src/migration/import.js';

let home: string,
  runtime: Awaited<ReturnType<typeof openRuntime>>,
  manager: ReturnType<typeof createConnections>,
  networkCalls: number;
const invalidate = jest.fn();
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-forms-'));
  runtime = await openRuntime(home);
  runtime.providers.vault.initialize(randomBytes(32));
  networkCalls = 0;
  invalidate.mockClear();
  manager = createConnections(runtime, {
    invalidate,
    test: async (row) => {
      networkCalls++;
      if (row.name === 'A') throw Error('canary');
      return true;
    },
  });
});
afterEach(() => {
  runtime.close();
  rmSync(home, { recursive: true, force: true });
});

test('offline create, edit, duplicate, stale revision, move, test, disable', async () => {
  const draft = newConnection('sqlite');
  draft.name = 'A';
  draft.config.file = ':memory:';
  expect(await manager.saveConnection(draft, 0)).toBe(1);
  const original = manager.get(draft.id);
  const groupId = manager.createGroup('Project', 1);
  const moved = { ...original, groupId };
  await expect(manager.saveConnection(moved, 1)).rejects.toThrow(/revision/i);
  await manager.saveConnection(moved, 2);
  expect([networkCalls, manager.get(draft.id).policyId]).toEqual([0, original.policyId]);
  const copy = manager.duplicate(draft.id);
  copy.name = 'B';
  await manager.saveConnection(copy, 3);
  const review = manager.reviewGroup(groupId, 'enable');
  await expect(manager.bulk({ ...review, ids: [copy.id] })).rejects.toThrow();
  await manager.bulk(review);
  expect(manager.discover()).toHaveLength(2);
  await expect(manager.bulk(review)).rejects.toThrow();
  const outcomes = await manager.bulk(manager.reviewGroup(groupId, 'test'));
  expect(outcomes.map((o) => o.ok).sort()).toEqual([false, true]);
  expect(JSON.stringify(outcomes)).not.toContain('canary');
  expect(networkCalls).toBe(2);
  expect(manager.execution(copy.id).enabled).toBe(true);
  await manager.bulk(manager.reviewGroup(groupId, 'disable'));
  expect(invalidate).toHaveBeenLastCalledWith(review.ids);
  expect(manager.discover()).toEqual([]);
  expect(() => manager.execution(copy.id)).toThrow();
});
test('trusted URI input drops password, editing fields changes effective settings, restore checks references', async () => {
  const form = connectionForm(manager);
  const screen = await form.dispatch({
    type: 'uri',
    value: 'postgresql://user:canary@db:5555/app?sslmode=verify-full',
  });
  expect(JSON.stringify(screen)).not.toContain('canary');
  await form.dispatch({ type: 'set', field: 'name', value: 'Dev' });
  await form.dispatch({ type: 'set', field: 'max_rows', value: '42' });
  await form.dispatch({ type: 'save' });
  const [row] = manager.list();
  expect(row.config).toMatchObject({
    port: 5555,
    ssl: true,
    ssl_verify: true,
    max_rows: 42,
    select_only: true,
  });
  expect(row.extension.max_rows).toBe(42);
  const data = previewExport(manager);
  expect(data).not.toContain('canary');
  runtime.stores.config.delete('connection:' + row.id);
  await restoreExport(manager, data, 1);
  expect(manager.get(row.id)).toEqual({ ...row, revision: 2 });
});
test('explicit INI review preserves effective settings and excludes secret data', async () => {
  const path = join(home, 'source.ini');
  writeFileSync(
    path,
    '[database.sql]\ntype=mssql\nhost=db\nusername=user\npassword=canary\n[extension]\nmax_batch_size=4',
    { mode: 0o600 }
  );
  const form = importForm(createImporter(runtime, 'vault', home));
  const review = await form.preview(path);
  expect(manager.list()).toHaveLength(0);
  await form.confirm(review.confirmationIds);
  const [row] = manager.list();
  expect(row.extension.max_batch_size).toBe(4);
  expect(manager.duplicate(row.id).credentials).toEqual({});
  const data = previewExport(manager);
  expect(data).not.toContain('canary');
  runtime.stores.config.delete('connection:' + row.id);
  runtime.stores.config.delete('owner:' + row.credentials.database!.id);
  await expect(restoreExport(manager, data, 1)).rejects.toThrow(/reference/i);
  expect(manager.list()).toHaveLength(0);
});

test('editing imported SSH, Azure and redaction rules preserves effective settings', async () => {
  const path = join(home, 'import.ini');
  writeFileSync(
    path,
    `[database.cloud]
type=postgresql
username=reader
host=cloud
authentication=azure-cli
[database.tunnel]
type=mysql
host=private
username=reader
ssh_host=jump
ssh_username=login
ssh_password=canary
redaction_enabled=true
redaction_rules=email:partial_mask,secret:replace:MASK
[security]
max_joins=3
[extension]
query_timeout=5000`,
    { mode: 0o600 }
  );
  const form = importForm(createImporter(runtime, 'vault', home));
  const review = await form.preview(path);
  await form.confirm(review.confirmationIds);
  const ui = connectionForm(manager);
  for (const row of manager.list()) {
    const editor = await ui.dispatch({ type: 'edit', id: row.id });
    expect(JSON.stringify(editor)).not.toContain('canary');
    await ui.dispatch({ type: 'set', field: 'name', value: row.name + ' 2' });
    await ui.dispatch({ type: 'save' });
    const saved = manager.get(row.id);
    expect(saved.security.max_joins).toBe(3);
    expect(saved.config.query_timeout).toBe(5000);
    expect(saved.credentials).toEqual(row.credentials);
    expect(saved.config.redaction).toEqual(row.config.redaction);
  }
  expect(previewExport(manager)).not.toContain('canary');
});
test('two sessions, gated writable migration, ungrouped review, atomic malformed restore', async () => {
  const path = join(home, 'legacy.ini');
  writeFileSync(path, '[database.file]\ntype=sqlite\nfile=db\nselect_only=false', { mode: 0o600 });
  const form = importForm(createImporter(runtime, 'vault', home));
  const review = await form.preview(path);
  await form.confirm(review.confirmationIds);
  const [row] = manager.list();
  const a = connectionForm(manager),
    b = connectionForm(manager);
  const affected = await a.dispatch({ type: 'review', action: 'enable' });
  const denied = await a.dispatch({ type: 'confirm', ids: affected.review!.ids });
  expect(denied.outcomes).toEqual([
    {
      id: row.id,
      ok: false,
      status: 'failed',
      reason: 'Choose a permission profile before enabling',
    },
  ]);
  await a.dispatch({ type: 'edit', id: row.id });
  await b.dispatch({ type: 'edit', id: row.id });
  await a.dispatch({ type: 'set', field: 'policyId', value: 'read-only' });
  await a.dispatch({ type: 'set', field: 'select_only', value: 'true' });
  await a.dispatch({ type: 'save' });
  await expect(b.dispatch({ type: 'save' })).rejects.toThrow(/revision/);
  await a.dispatch({ type: 'review', action: 'enable' });
  await a.dispatch({ type: 'confirm', ids: [row.id] });
  const data = JSON.parse(previewExport(manager));
  data.groups.push({ id: 'extra', name: 'Extra' });
  data.connections[0].id = 'new';
  data.connections[0].name = 'new';
  data.connections[0].config.password = 'canary';
  await expect(restoreExport(manager, JSON.stringify(data), 3)).rejects.toThrow(/field/);
  expect(manager.groups()).toEqual([]);
  expect(manager.list()).toHaveLength(1);
  expect(networkCalls).toBe(0);
});
test('reject accidental pasted credentials on form input and sanitize URI failures', async () => {
  const form = connectionForm(manager);
  await form.dispatch({ type: 'new', adapter: 'mysql' });
  await expect(
    form.dispatch({ type: 'set', field: 'host', value: 'mysql://user:canary@db' })
  ).rejects.toThrow(/credentials/);
  await expect(
    form.dispatch({ type: 'uri', value: 'mysql://user:canary@db/app?token=canary' })
  ).rejects.toThrow(/Invalid connection URI/);
  expect(JSON.stringify(form.view())).not.toContain('canary');
});

test('guided credential selection, group assignment and emergency disable after reference loss', async () => {
  const ref = { provider: 'environment' as const, id: 'reader' };
  runtime.stores.config.set('identity:reader', { provider: 'environment', name: 'ARGOS_READER' });
  const form = connectionForm(manager, () => ({
    credentials: [{ id: 'reader', name: 'Reader', ref }],
  }));
  const groups = (await form.dispatch({ type: 'group', name: 'Production' })).groups;
  await form.dispatch({ type: 'new', adapter: 'mssql' });
  for (const [field, value] of Object.entries({
    name: 'Reports',
    host: 'db',
    username: 'reader',
    groupId: groups[0].id,
    enabled: 'true',
  }))
    await form.dispatch({ type: 'set', field, value });
  await expect(form.dispatch({ type: 'save' })).rejects.toThrow(/password/);
  await form.dispatch({ type: 'credential', slot: 'database', ref });
  await form.dispatch({ type: 'save' });
  const [row] = manager.discover();
  expect(manager.execution(row.id).credentials.database).toEqual(ref);
  runtime.stores.config.delete('identity:reader');
  await form.dispatch({ type: 'review', groupId: groups[0].id, action: 'disable' });
  await form.dispatch({ type: 'confirm', ids: [row.id] });
  expect(manager.discover()).toHaveLength(0);
  expect(invalidate).toHaveBeenLastCalledWith([row.id]);
  expect(networkCalls).toBe(0);
});

test('mixed group reports invalid members and rolls back valid members together', async () => {
  const good = newConnection('sqlite');
  good.name = 'Working';
  good.config.file = ':memory:';
  await manager.saveConnection(good, 0);
  const bad = manager.duplicate(good.id);
  bad.policyId = 'legacy';
  await manager.saveConnection(bad, 1);
  invalidate.mockClear();
  const form = connectionForm(manager);
  const review = await form.dispatch({ type: 'review', action: 'enable' });
  const result = await form.dispatch({ type: 'confirm', ids: review.review!.ids });
  expect(result.outcomes).toEqual(
    expect.arrayContaining([
      { id: good.id, ok: false, status: 'rolled-back' },
      {
        id: bad.id,
        ok: false,
        status: 'failed',
        reason: 'Choose a permission profile before enabling',
      },
    ])
  );
  expect(manager.revision()).toBe(2);
  expect(manager.discover()).toHaveLength(0);
  expect(invalidate).not.toHaveBeenCalled();
});
test('revocation skips name checks on changed and unrelated legacy entries', async () => {
  const row = newConnection('sqlite');
  row.name = 'Main';
  row.config.file = ':memory:';
  row.enabled = true;
  await manager.saveConnection(row, 0);
  runtime.stores.config.set('connection:legacy', {
    ...row,
    name: 'token=legacy',
    groupId: 'other',
    revision: 1,
  });
  await manager.bulk(manager.reviewGroup(undefined, 'disable'));
  expect(manager.get(row.id).enabled).toBe(false);
  expect(manager.get('legacy').enabled).toBe(true);
  await manager.bulk(manager.reviewGroup('other', 'disable'));
  expect(manager.get('legacy').enabled).toBe(false);
  expect(manager.get('legacy').name).toBe('token=legacy');
  expect(invalidate).toHaveBeenLastCalledWith(['legacy']);
});
test('MySQL form explains how to verify the endpoint when given an IP address', async () => {
  const form = connectionForm(manager);
  await form.dispatch({ type: 'new', adapter: 'mysql' });
  const view = await form.dispatch({ type: 'set', field: 'host', value: '127.0.0.1' });
  expect(view.notice).toMatch(/DNS/);
  const updated = await form.dispatch({ type: 'set', field: 'host', value: 'db.example.test' });
  expect(updated.notice).toBe('');
});
test('the retired name correction option survives import and edit without a control', async () => {
  const path = join(home, 'source.ini');
  writeFileSync(path, '[database.file]\ntype=sqlite\nfile=db\nname_check=false', { mode: 0o600 });
  const form = importForm(createImporter(runtime, 'vault', home));
  const review = await form.preview(path);
  await form.confirm(review.confirmationIds);
  const [row] = manager.list();
  expect(row.config.name_check).toBe(false);
  const ui = connectionForm(manager);
  const view = await ui.dispatch({ type: 'edit', id: row.id });
  expect(view.editor!.fields.map((f) => f.key)).not.toContain('name_check');
  await expect(ui.dispatch({ type: 'set', field: 'name_check', value: 'true' })).rejects.toThrow();
  await ui.dispatch({ type: 'set', field: 'name', value: 'Updated' });
  await ui.dispatch({ type: 'save' });
  expect(manager.get(row.id).config.name_check).toBe(false);
});
