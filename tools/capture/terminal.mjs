/** Render Argos 7 documentation from the compiled terminal and disposable local state. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { managementController } from '../../dist/management/controller.js';
import { createDiagnostics } from '../../dist/management/diagnostics.js';
import { openRuntime } from '../../dist/service/runtime.js';
import { renderAlert } from '../../dist/terminal/alert.js';
import { renderMenu } from '../../dist/terminal/menu.js';
import { render } from '../../dist/terminal/render.js';
import { renderSetup } from '../../dist/terminal/setup.js';
import { approvalAlert, approvalItem, cells, initialView } from '../../dist/ui/model.js';
import { reduce } from '../../dist/ui/reduce.js';
import { framePage } from './frame.mjs';
import { renderPng } from './render.mjs';

delete process.env.NO_COLOR;
process.env.COLORTERM = 'truecolor';
const out = fileURLToPath(new URL('../../docs/images/terminal/', import.meta.url));
const cols = 92;
const shots = [];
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
  const dashboard = reduce(initialView(cols, 10), {
    type: 'refresh',
    screen: 'connections',
    items,
  });
  capture('connections', render(dashboard, false, ''));
  const pending = reduce(dashboard, {
    type: 'refresh',
    screen: 'approvals',
    pendingCount: 1,
    items: [
      approvalItem({
        id: 'c80d4f16-674b-4000-8000-000000000001',
        deadline: Date.parse('2026-12-17T14:32:00Z'),
      }),
    ],
  });
  capture('approval', renderAlert(pending, approvalAlert(pending)));
}

const home = await mkdtemp(join(tmpdir(), 'argos-docs-'));
const session = new AbortController();
let runtime, service;
try {
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
  await examples(runtime, service, session.signal);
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
console.log('Captured ' + shots.length + ' terminal screenshots in ' + out);
