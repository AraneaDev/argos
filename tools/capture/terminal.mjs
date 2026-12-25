/** Render Argos 7 documentation from the compiled terminal and disposable local state. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { newConnection, parseFields } from '../../dist/management/connections.js';
import { managementController } from '../../dist/management/controller.js';
import { createDiagnostics } from '../../dist/management/diagnostics.js';
import { createRouter } from '../../dist/service/router.js';
import { openRuntime } from '../../dist/service/runtime.js';
import { renderMenu } from '../../dist/terminal/menu.js';
import { paintRows } from '../../dist/terminal/paint.js';
import { render } from '../../dist/terminal/render.js';
import { renderSetup } from '../../dist/terminal/setup.js';
import { layoutFrame } from '../../dist/ui/frame.js';
import { insightLoader } from '../../dist/ui/insight.js';
import {
  alertFrame,
  approvalAlert,
  approvalItem,
  cells,
  initialView,
  screenFrame,
} from '../../dist/ui/model.js';
import { reduce } from '../../dist/ui/reduce.js';
import { framePage } from './frame.mjs';
import { renderPng } from './render.mjs';
import { openTui } from './tui.mjs';

delete process.env.NO_COLOR;
process.env.COLORTERM = 'truecolor';
const out = fileURLToPath(new URL('../../docs/images/terminal/', import.meta.url));
const cols = 92;
const shots = [];
const paneOut = fileURLToPath(new URL('../../docs/images/claude-code/', import.meta.url));
const paneCols = 120;
const paneShots = [];
function capture(name, ansi) {
  const text = ansi.replaceAll('\r\n', '\n');
  const lines = stripVTControlCharacters(text).split('\n');
  if (lines.some((line) => cells(line) > cols)) throw Error('Overflow in ' + name);
  const rows = lines.length;
  shots.push({ name, rows, page: framePage(text, { cols, rows, theme: 'knossos' }) });
}

async function examples(runtime, service, signal) {
  const controller = managementController(runtime, service, signal);
  let page;
  async function open(target) {
    page = await controller.read('menu', target, signal);
  }
  function index(label) {
    const at = page.items.findIndex((item) => item.label.startsWith(label));
    if (at < 0) throw Error('Missing ' + label + ' on ' + page.title);
    return at;
  }
  function choice(label) {
    return { key: page.items[index(label)].key };
  }
  async function choose(label, value) {
    const input = choice(label);
    if (value !== undefined) input.value = value;
    page = await controller.read('choose', input, signal);
  }
  function menu(name, label, rows) {
    capture(name, renderMenu(page, index(label), cols, rows, '', true, 0, false));
  }

  await open('sqlite');
  await choose('Name', 'scratch');
  await choose('File', '/tmp/argos-demo/shop.sqlite');
  menu('connection', 'File', 21);
  for (const name of ['analytics', 'catalog', 'inventory']) {
    await open('sqlite');
    await choose('Name', name);
    await choose('File', ':memory:');
    await choose('Enabled');
    await choose('Yes');
    await controller.prepare('apply', choice('Save offline')).run(signal, {});
  }
  await open('home');
  capture('setup', renderSetup(page, index('New connection'), cols, 16, '', 0, 'Standard'));

  await open('redaction');
  await choose('Create profile from template');
  await choose('Secrets');
  await choose('New profile name', 'Support');
  await choose('Add rule', '*phone*');
  menu('redaction', 'Last characters', 14);

  await open('policies');
  await choose('Developer');
  await choose('Duplicate', 'Team');
  menu('permissions', 'read ·', 27);

  const items = service.connections
    .list()
    .map(({ id, name, revision }) => ({ id, name, revision }));
  const dashboard = reduce(initialView(cols, 16), {
    type: 'refresh',
    screen: 'connections',
    items,
  });
  capture('connections', render(dashboard));
}

/** Every pane tab, the management pages and an approval, from the real service and a disposable shop database. */
async function insight(runtime, service, signal) {
  const file = join(home, 'shop.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, city TEXT);
    CREATE TABLE products(id INTEGER PRIMARY KEY, title TEXT NOT NULL, price REAL NOT NULL);
    CREATE TABLE orders(id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
      product_id INTEGER NOT NULL REFERENCES products(id), status TEXT NOT NULL, total REAL NOT NULL);
    CREATE VIEW open_orders AS SELECT id, customer_id, total FROM orders WHERE status = 'open';
    INSERT INTO customers VALUES (1,'Ada','ada@example.com','Utrecht'),(2,'Bram','bram@example.com','Delft'),
      (3,'Chloe','chloe@example.com','Gent'),(4,'Daan','daan@example.com','Breda');
    INSERT INTO products VALUES (1,'Desk lamp',39.5),(2,'Notebook',6.25),(3,'Monitor arm',89);
    INSERT INTO orders VALUES (1,1,3,'paid',89),(2,2,2,'open',12.5),(3,3,1,'paid',79),(4,1,2,'open',6.25),
      (5,4,3,'paid',178);
  `);
  db.close();
  const row = newConnection('sqlite');
  await service.connections.saveConnection(
    {
      ...row,
      ...parseFields({ type: 'sqlite', file, select_only: 'false' }, {}),
      name: 'shop',
      enabled: true,
      policyId: 'developer',
    },
    service.connections.revision()
  );
  const session = { id: 'docs', channel: 'local', requestId: 'docs', signal, disconnected: signal };
  const tool = async (name, args) => {
    const result = await service.tool(session, name, { database: row.id, ...args });
    if (result.isError) throw Error(name + ' failed: ' + result.content[0].text);
  };
  await tool('sql_get_schema', {});
  for (const query of [
    'SELECT COUNT(*) AS customers FROM customers',
    'SELECT title, price FROM products WHERE price > 20 ORDER BY price DESC',
    'SELECT c.name, c.city, COUNT(o.id) AS orders, SUM(o.total) AS revenue\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nGROUP BY c.id\nORDER BY revenue DESC',
  ])
    await tool('sql_query', { query });

  const { route } = createRouter(
    'docs',
    runtime.stores,
    undefined,
    undefined,
    service.approvals,
    service
  );
  let view = reduce(initialView(paneCols, 30), {
    type: 'refresh',
    screen: 'connections',
    items: service.connections
      .list()
      .filter((c) => c.enabled)
      .map(({ id, name, revision }) => ({ id, name, revision })),
  });
  const loader = insightLoader(
    {
      overview: () => route(session, 'pane.overview', null),
      detail: (request) => route(session, 'pane.detail', request),
      failure: String,
    },
    {
      read: () => view,
      update: (change) => {
        view = change(view);
      },
    }
  );
  function keep(name, frame, rows) {
    const lines = paintRows(layoutFrame(frame, paneCols, rows));
    if (lines.some((line) => cells(stripVTControlCharacters(line)) > paneCols))
      throw Error('Overflow in ' + name);
    paneShots.push({
      name,
      rows: lines.length,
      page: framePage(lines.join('\n'), {
        cols: paneCols,
        rows: lines.length,
        theme: 'knossos',
      }),
    });
  }
  async function pane(screen, rows) {
    view = reduce({ ...view, height: rows }, { type: 'open', screen });
    if (screen === 'schema') view = { ...view, schemaConnection: row.id };
    loader.reset();
    // The overview selects a row, the next poll loads that row's details.
    for (let i = 0; i < 3; i++) await loader.poll();
    if (screen === 'activity') view = { ...view, selectedId: row.id };
    keep(screen, screenFrame(view, 'pane'), rows);
  }
  await pane('queries', 38);
  await pane('schema', 34);
  await pane('connections', 32);
  await pane('activity', 32);
  await pane('audit', 32);

  const tui = await openTui(home, runtime, service, { cols });
  try {
    await management(tui);
    await approval(tui);
  } finally {
    await tui.close();
  }

  /** A delete that needs approval, shown in the pane and the terminal, then withdrawn. */
  async function approval(tui) {
    const caller = new AbortController();
    const asked = service
      .tool(
        {
          ...session,
          requestId: 'docs-delete',
          signal: caller.signal,
          disconnected: caller.signal,
        },
        'sql_query',
        { database: row.id, query: 'DELETE FROM orders\nWHERE id = ?', params: [2] }
      )
      .catch(() => undefined);
    try {
      await tui.until('Approval required');
      const { approvals } = await route(session, 'changes', null);
      view = reduce(view, {
        type: 'refresh',
        screen: 'approvals',
        pendingCount: approvals.length,
        items: approvals.map(approvalItem),
      });
      keep('approval', alertFrame(view, approvalAlert(view)), 12);
      view = { ...view, alerts: [] };
      await pane('approvals', 32);

      capture('approval', await tui.shot(12));
      // A review belongs to one window size, so the window gets its size first.
      await tui.shot(REVIEW_ROWS);
      await tui.press('v');
      await tui.until('approve once');
      capture('approval-review', tui.frame());
      await tui.press('n');
      await tui.until('Deny request');
      // Back to the queue and in again, without the word that the review was cancelled.
      await tui.press('escape');
      await tui.until('Select a request');
      await tui.press('enter');
      await tui.until('Deny request');
      capture('approval-request', await tui.shot(12));
    } finally {
      caller.abort();
      await asked;
    }
  }
}

const REVIEW_ROWS = 20;

/** The management pages, reached with the keys a person would press. */
async function management(tui) {
  const page = async (name, rows) => capture(name, await tui.shot(rows));
  const visit = async (section, label, name, rows) => {
    await tui.press(section);
    await tui.select(label);
    await tui.press('enter');
    await page(name, rows);
    await tui.press('escape');
    await tui.until('Manage connections');
  };
  await tui.press('m');
  await tui.until('Choose management security');
  await page('security-mode', 16);
  await tui.press('enter', 'y');
  await tui.until('Manage connections');
  await tui.press('1');
  await tui.select('shop');
  await tui.press('enter');
  await page('database', 20);
  await tui.press('escape');
  await tui.until('Manage connections');
  for (const [key, name] of [
    ['2', 'manage-groups'],
    ['3', 'manage-security'],
    ['4', 'manage-redaction'],
    ['5', 'manage-files'],
    ['6', 'manage-activity'],
  ]) {
    await tui.press(key);
    await page(name, 16);
  }
  await visit('3', 'Security and vault', 'vault', 16);
  await visit('3', 'Credentials and SSH', 'credentials', 16);
  await visit('3', 'Permission profiles', 'profiles', 16);
  await visit('4', 'Redaction profiles', 'redaction-profiles', 16);
  await visit('6', 'Recording', 'recording', 17);
  await visit('6', 'Activity', 'activity', 26);
  await visit('6', 'Security audit', 'audit', 24);
  await tui.press('q');
}

const home = await mkdtemp(join(tmpdir(), 'argos-docs-'));
const session = new AbortController();
let runtime, service;
try {
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
  await examples(runtime, service, session.signal);
  await insight(runtime, service, session.signal);
} finally {
  session.abort();
  await service?.close();
  runtime?.close();
  await rm(home, { recursive: true, force: true });
}
await mkdir(out, { recursive: true });
await renderPng(
  shots.map((s) => s.page),
  shots.map((s) => join(out, s.name + '.png')),
  { cols, rows: Math.max(...shots.map((s) => s.rows)) }
);
await mkdir(paneOut, { recursive: true });
await renderPng(
  paneShots.map((s) => s.page),
  paneShots.map((s) => join(paneOut, s.name + '.png')),
  { cols: paneCols, rows: Math.max(...paneShots.map((s) => s.rows)) }
);
console.log(
  'Captured ' +
    shots.length +
    ' terminal and ' +
    paneShots.length +
    ' pane screenshots in docs/images'
);
