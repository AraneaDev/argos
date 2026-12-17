jest.unmock('sqlite3');
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { newConnection, parseFields } from '../../../src/management/connections.js';
import { managementController } from '../../../src/management/controller.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { createManagement } from '../../../src/policy/session.js';
import { builtins } from '../../../src/policy/evaluate.js';
import { handshake, serve } from '../../../src/service/protocol.js';
import { createRouter, request } from '../../../src/service/router.js';
import { openRuntime } from '../../../src/service/runtime.js';
import { runTerminal } from '../../../src/terminal/run.js';
import { interactive } from '../../../src/ui/security.js';
import type { RecordingLevel } from '../../../src/activity/recording.js';

const password = 'protected-management';
let cleanup: () => Promise<void>;
afterEach(async () => cleanup?.());

async function fixture(level: RecordingLevel, target?: string, approval = false) {
  const home = mkdtempSync(join(tmpdir(), 'argos-view-'));
  const file = home + '.sqlite';
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE sample(title TEXT, password TEXT); INSERT INTO sample VALUES ('sample-visible','sample-hidden')"
  );
  db.exec("BEGIN; CREATE TABLE escaped(v TEXT); INSERT INTO escaped VALUES (char(27) || '[2J')");
  for (let i = 2; i <= 51; i++) db.prepare('INSERT INTO sample VALUES (?,null)').run('item' + i);
  db.exec('COMMIT');
  db.close();
  const runtime = await openRuntime(home);
  const service = createDiagnostics(runtime);
  const management = createManagement(runtime, (signal) =>
    managementController(runtime, service, signal)
  );
  const { route } = createRouter(
    'owner',
    runtime.stores,
    undefined,
    management,
    service.approvals,
    service
  );
  const server = createServer((socket) => serve(socket, 'owner', route, () => undefined));
  const path =
    process.platform === 'win32' ? '\\\\.\\pipe\\' + home.split('\\').pop() : join(home, 'ui.sock');
  server.listen(path);
  await once(server, 'listening');
  const a = await handshake(createConnection(path)),
    b = await handshake(createConnection(path));
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 85, rows: 18 });
  let frames = '';
  output.on('data', (data) => (frames += data.toString()));
  let running: Promise<void> | undefined;
  cleanup = async () => {
    input.write('\x03');
    await running;
    a.close();
    b.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    management.close();
    await service.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(file, { force: true });
  };
  if (approval)
    runtime.stores.config.set('policy:custom', {
      ...builtins[0],
      id: 'custom',
      revision: 1,
      rules: { ...builtins[0].rules, read: 'approve' },
    });
  const row = newConnection('sqlite');
  const { id } = row;
  await service.connections.saveConnection(
    {
      ...row,
      ...parseFields({ type: 'sqlite', file, select_only: 'false' }, {}),
      name: 'Demo',
      enabled: true,
      allowReveal: true,
      policyId: approval ? 'custom' : 'developer',
    },
    0
  );
  await service.recording.applyRecording(id, level);
  const revision = service.connections.get(id).revision;
  const auth = target === 'results';
  await interactive(
    a,
    'setup',
    { mode: auth ? 'protected' : 'standard', idleMs: 60000 },
    async () => (auth ? { newPassword: password } : {})
  );
  await interactive(b, 'login', null, async () => (auth ? { password } : {}));
  const query = (sql = 'SELECT title, password FROM sample') =>
    request(b, 'editor', { id, revision, sql });
  const last = () => stripVTControlCharacters(frames.split('\x1b[2J').pop()!);
  const wait = async (label: string) => {
    for (let i = 0; i < 300; i++) {
      if (last().includes(label)) return;
      await delay(10);
    }
    throw Error('Missing ' + label + ' in ' + last());
  };
  const send = async (keys: string, label: string) => {
    input.write(keys);
    await wait(label);
  };
  const open = async (key?: string) => {
    running = runTerminal(a, { input, output }, target ? { target } : undefined);
    if (key) {
      await wait('Demo');
      await send(key + 'd', 'Choose connection');
    }
    await wait('Choose connection');
    await send(
      'd',
      level === 'metadata'
        ? 'Metadata only'
        : level === 'sql'
          ? 'SQL only'
          : level[0].toUpperCase() + level.slice(1)
    );
  };
  const disk = () =>
    readdirSync(home, { recursive: true, withFileTypes: true })
      .filter(
        (e) =>
          e.isFile() &&
          /sample-visible|sample-hidden|private_sql/.test(
            readFileSync(join(e.parentPath, e.name)).toString()
          )
      )
      .map((e) => e.name);
  return {
    a,
    b,
    service,
    id,
    revision,
    query,
    last,
    wait,
    send,
    open,
    input,
    output,
    disk,
    runtime,
    all: () => frames,
  };
}

test.each(['off', 'ephemeral'] as const)(
  'standalone %s editor delivers a single read and never saves the draft or response',
  async (level) => {
    const ui = await fixture(level);
    await ui.open('3');
    await ui.send('i', 'Enter SQL');
    await ui.send("SELECT title, password FROM sample WHERE title != 'private_sql'\r", 'r Run');
    await ui.send('a', 'No pending');
    expect(ui.last()).not.toContain('private_sql');
    await ui.send('q', 'private_sql');
    await ui.send('r', 'sample-visible');
    expect(ui.all()).not.toContain('sample-hidden');
    await ui.send(']', 'item51');
    await ui.send('[', 'sample-visible');
    await ui.send('b', 'i Edit');
    expect(ui.last()).not.toContain('private_sql');
    await ui.send('i', 'Enter SQL');
    await ui.send('DELETE FROM sample\r', 'r Run');
    await ui.send('r', 'Failed');
    await ui.send('l', level === 'off' ? 'Inspection off' : 'editor');
    expect(ui.last()).not.toMatch(/Pin |Draft/);
    expect(ui.disk()).toEqual([]);
  }
);

test('local handoff inspects sanitized history and pinned rows in both directions, clears cache and purges the screen when policy changes', async () => {
  const ui = await fixture('full', 'queries');
  await ui.query();
  await ui.open();
  await ui.send('d', 'sample-visible');
  expect(ui.last()).toContain('SELECT title');
  expect(ui.last()).not.toContain('Reveal');
  await ui.send(']', 'item51');
  await ui.send('[', 'sample-visible');
  await ui.send('p', 'Pin query');
  await ui.send('y', 'Unpin');
  await ui.send('b', 'History');
  await ui.send('p', 'Pins');
  await ui.send('d', 'sample-visible');
  await ui.send('p', 'Unpin query');
  await ui.send('y', 'Pin ');
  await ui.send('b', 'No entries');
  const key = 'connection:' + ui.id + ':probe';
  ui.runtime.stores.cache.set(key, 'probe');
  // The review can span pages: read them all before the decision appears.
  await ui.send('c', 'Review');
  while (!ui.last().includes('Confirm')) await ui.send('\r', 'Review');
  await ui.send('y', 'Cache cleared');
  expect(ui.runtime.stores.cache.get(key)).toBeUndefined();
  await ui.send('h', 'History');
  await ui.send('d', 'sample-visible');
  await ui.service.recording.applyRecording(ui.id, 'off');
  await ui.wait('Changed');
  expect(ui.last()).not.toMatch(/sample-visible|SELECT/);
});

test('a wide terminal shows the history list beside the open page, a narrow one shows the page alone', async () => {
  const ui = await fixture('full', 'queries');
  await ui.query();
  await ui.open();
  ui.output.columns = 140;
  ui.output.rows = 30;
  ui.output.emit('resize');
  await ui.send('h', 'History');
  await ui.send('d', 'SELECT title');
  const wide = ui.last().split('\n');
  // The list column holds the selected row; the page runs beside it, past the list's width.
  expect(wide.some((line) => line.includes('› ') && line.trimEnd().length > 80)).toBe(true);
  expect(ui.last()).toContain('p Pin');
  ui.output.columns = 70;
  ui.output.rows = 18;
  ui.output.emit('resize');
  await ui.send('h', 'History');
  await ui.send('d', 'SELECT title');
  expect(
    ui
      .last()
      .split('\n')
      .some((line) => line.includes('› ') && line.trimEnd().length > 60)
  ).toBe(false);
  expect(ui.last()).toContain('[ Prev');
});

test('the connection chooser names its keys and shows its help once, every line reachable', async () => {
  const ui = await fixture('full', 'editor');
  await ui.open();
  ui.output.columns = 100;
  ui.output.rows = 8;
  ui.output.emit('resize');
  await ui.send('t', 'Choose connection');
  expect(ui.last()).toContain('↑↓ Move');
  expect(ui.last()).not.toContain('Enterb');
  await ui.send('?', 'Keys · b Back');
  expect(ui.last().split('PgUp PgDn').length).toBe(2);
  expect(ui.last()).not.toContain('│');
  await ui.send('jjjjjjjjjjjj', 'b Cancel run');
});

test('local handoff authenticates reveal separately, clears on origin exit and never hands off a password', async () => {
  const ui = await fixture('ephemeral', 'results');
  await ui.query();
  await ui.open();
  await ui.send('d', 'Reveal');
  await ui.send('v', 'View original cells once');
  await ui.send('y', 'Management password');
  expect(ui.all()).not.toContain('sample-hidden');
  await ui.send(password + '\r', 'sample-hidden');
  expect(ui.all()).not.toContain(password);
  ui.b.close();
  await ui.wait('Expired');
  expect(ui.last()).not.toMatch(/sample-hidden|sample-visible|SELECT/);
  expect(ui.disk()).toEqual([]);
});

test('the editor can approve its own pending read, without replay or saving raw SQL', async () => {
  const ui = await fixture('sql', 'editor', true);
  await ui.open();
  await ui.send('i', 'Enter SQL');
  await ui.send("SELECT title FROM sample WHERE title != 'private_sql'\r", 'r Run');
  await ui.send('s', 'Replace draft');
  await ui.send('y', 'Draft saved');
  expect(ui.service.recording.draft(ui)).toBe('SELECT title FROM sample WHERE title != ?');
  await ui.send('r', 'Approvals (1)');
  await ui.send('a', 'Pending');
  await ui.send('d', 'Inspect exact input');
  await ui.send('d', 'Confirm');
  await ui.send('y', 'Finish review');
  await ui.send('y', 'Approve once');
  await ui.send('y', 'Approved once');
  await ui.send('q', 'sample-visible');
  expect(ui.service.recording.list(ui, 'history').entries).toHaveLength(1);
  await ui.send('b', 'i Edit');
  await ui.send('o', 'Sanitized draft loaded');
  expect(ui.last()).toContain('title != ?');
  await ui.send('i', 'Enter SQL');
  await ui.send('\x15\r', 'r Run');
  await ui.send('s', 'Delete draft');
  await ui.send('y', 'Draft deleted');
  expect(ui.service.recording.draft(ui)).toBeNull();
  expect(ui.disk()).toEqual([]);
});

test('locking the vault clears a consumed reveal even when the viewer authenticated with a password', async () => {
  const ui = await fixture('full', 'results');
  await ui.query();
  await ui.open();
  await ui.send('d', 'Reveal');
  await ui.send('v', 'View original cells once');
  await ui.send('y', 'Management password');
  await ui.send(password + '\r', 'sample-hidden');
  await interactive(ui.b, 'vault-lock', null, async () => ({}));
  await ui.wait('Expired');
  expect(ui.last()).not.toContain('sample-hidden');
});

test('policy revocation while editing cancels the draft and consumes trailing input', async () => {
  const ui = await fixture('ephemeral', 'editor');
  await ui.open();
  await ui.send('i', 'Enter SQL');
  await ui.send('private_sql', 'private_sql');
  await ui.service.recording.applyRecording(ui.id, 'off');
  await ui.wait('press Enter');
  ui.input.write('qqq');
  expect(ui.last()).not.toContain('private_sql');
  await ui.send('\r', 'Choose connection');
});

test('narrow result pages wrap long cells, escape controls and expose all rows and truncation', async () => {
  const ui = await fixture('full', 'results');
  await ui.query(
    "SELECT 'longlonglonglonglonglonglonglonglonglonglonglongtail' AS wide, title FROM sample"
  );
  await ui.open();
  ui.output.columns = 26;
  ui.output.rows = 7;
  ui.output.emit('resize');
  await ui.send('d', 'rows');
  await ui.send('jjjjjjjj', 'tail');
  await ui.send(']', 'Rows 51');
  await ui.send('jjj', 'item51');
  ui.input.write('b');
  await ui.wait('Live');
  ui.output.columns = 85;
  ui.output.rows = 18;
  ui.output.emit('resize');
  await ui.send('h', 'History');
  await ui.send('d', 'Truncated');
  expect(ui.last()).toContain('Results omitted');
  expect(ui.last()).not.toContain('longlong');
});

test('fresh authentication never extends the original snapshot lifetime, even while the live result remains', async () => {
  const ui = await fixture('ephemeral', 'results');
  const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
  await ui.query();
  await ui.open();
  await ui.send('d', 'Reveal');
  await ui.send('v', 'View original cells once');
  await ui.send('y', 'Management password');
  clock.mockReturnValue(28000);
  await ui.send(password + '\r', 'sample-hidden');
  await ui.wait('Expired');
  expect(ui.last()).not.toContain('sample-hidden');
  expect(ui.service.recording.list(ui, 'live').entries).toHaveLength(1);
  await ui.send('r', 'editor');
  await ui.send('d', 'sample-visible');
  expect(ui.last()).not.toContain('Reveal');
});

test('metadata history traverses cursor pages and failed outcomes without access to text, results or reveals', async () => {
  const ui = await fixture('metadata', 'queries');
  await ui.query('SELECT title FROM missing_table');
  for (let i = 0; i < 50; i++) await ui.query('SELECT title FROM sample');
  await ui.open();
  await ui.send(']', 'Failed');
  await ui.send('d', 'SQL omitted');
  expect(ui.last()).toContain('Results omitted');
  expect(ui.last()).not.toMatch(/SELECT|sample-visible|Reveal/);
  await ui.send('b', 'Enter Details');
  await ui.send('[', 'OK');
  await ui.send('d', '51 rows');
  expect(ui.last()).toContain('SQL omitted');
  expect(ui.last()).toContain('Results omitted');
});

test('private SQL input can correct a token without deleting the suffix, with no automatic execution', async () => {
  const ui = await fixture('off', 'editor');
  await ui.open();
  await ui.send('i', 'Enter SQL');
  await ui.send('ELECT title FROM sample LIMIT 1\x1b[HS\r', 'r Run');
  expect(ui.last()).toContain('SELECT title FROM sample LIMIT 1');
  expect(ui.all()).not.toContain('sample-visible');
  await ui.send('r', 'sample-visible');
  expect(ui.last()).toContain('1 row ·');
});

test('interrupted fresh authentication on live source withdrawal consumes the rest of the password', async () => {
  const ui = await fixture('ephemeral', 'results');
  await ui.query();
  await ui.open();
  await ui.send('d', 'Reveal');
  await ui.send('v', 'View original cells once');
  await ui.send('y', 'Management password');
  ui.b.close();
  await ui.wait('press Enter');
  ui.input.write('qqq');
  expect(ui.last()).toContain('press Enter');
  await ui.send('\r', 'Choose connection');
});

test('narrow history still discloses truncation and controls are inert in result cells', async () => {
  const ui = await fixture('full', 'queries');
  await ui.query("SELECT 'input_marker' AS echo");
  await ui.open();
  ui.output.columns = 23;
  ui.output.rows = 8;
  ui.output.emit('resize');
  await ui.send('d', 'Truncated');
  expect(ui.last()).not.toContain('input_marker');
  await ui.send('b', 'Enter Details');
  await ui.send('e', 'i Edit');
  await ui.send('i', 'Enter SQL');
  await ui.send('SELECT v FROM escaped\r', 'r Run');
  await ui.send('r', '\\u001b[2J');
  await request(ui.b, 'management.lock', null);
  await ui.wait('Management locked');
  expect(ui.last()).not.toMatch(/SELECT|001b/);
});

test('the editor shows the selected target when two names look identical at the current width', async () => {
  const ui = await fixture('off', 'editor');
  const current = ui.service.connections.get(ui.id);
  const name = 'Two very similar target names';
  await ui.service.connections.saveConnection(
    { ...current, name: name + ' Production' },
    ui.service.connections.revision()
  );
  await ui.service.connections.saveConnection(
    { ...ui.service.connections.duplicate(ui.id), name: name + ' Staging', enabled: true },
    ui.service.connections.revision()
  );
  ui.output.columns = 24;
  ui.output.rows = 8;
  await ui.open();
  expect(ui.last()).toContain('Production');
  expect(ui.last()).not.toContain('Staging');
  await ui.send('t', 'Choose connection');
  ui.input.write('j');
  await ui.send('d', 'Staging');
  expect(ui.last()).not.toContain('Production');
});

test('opening a challenge near the original deadline cannot extend its password prompt', async () => {
  const ui = await fixture('ephemeral', 'results');
  const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
  await ui.query();
  clock.mockReturnValue(29000);
  await ui.open();
  await ui.send('d', 'Reveal');
  await ui.send('v', 'View original cells once');
  await ui.send('y', 'Management password');
  clock.mockReturnValue(30001);
  await ui.wait('press Enter');
  expect(ui.last()).not.toContain('Management password');
  expect(ui.service.recording.list(ui, 'live').entries).toHaveLength(1);
});
