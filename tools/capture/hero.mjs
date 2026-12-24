#!/usr/bin/env node
/**
 * Dev-only. Records docs/images/claude-code/hero.gif, and popup.png from it: a real Claude Code session
 * with the Argos 7 pane, in its own config dir, HOME and managed home.
 *
 *     npm run build && node tools/capture/hero.mjs
 *
 * It costs two short model turns on the signed-in account. The session gets a
 * copy of the access token without the refresh token, so it can never replace
 * the real login. Everything it starts is found by its own data dir and stopped.
 * The frames are kept in tools/capture/out/hero; `--rebuild` makes the GIF from them.
 */
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { newConnection, parseFields } from '../../dist/management/connections.js';
import { createDiagnostics } from '../../dist/management/diagnostics.js';
import { openRuntime } from '../../dist/service/runtime.js';
import { cells } from '../../dist/ui/model.js';
import { plain, send, snap, type, waitFor } from './driver.mjs';
import { framePage } from './frame.mjs';
import { buildGif } from './gif.mjs';
import { renderPng } from './render.mjs';
import {
  installExitHandlers,
  launchArgv,
  registerCleanup,
  runCleanups,
  sessionEnv,
  sessionName,
  stopSession,
} from './session.mjs';

const run = promisify(execFile);
const repo = fileURLToPath(new URL('../../', import.meta.url));
const out = path.join(repo, 'tools/capture/out/hero');
const gif = path.join(repo, 'docs/images/claude-code/hero.gif');
const popup = path.join(repo, 'docs/images/claude-code/popup.png');
const view = { cols: 180, rows: 44, theme: 'dark' };
const FPS = 8;
const ASK = 'Who are our best customers in shop?';
const DELETE = 'Delete order 2 from shop.';
const SYSTEM = [
  'This session is a short product demo of the argos MCP server.',
  'The connection is called shop (SQLite): customers(id, name, city), orders(id, customer_id, status, total).',
  'Answer each request with exactly one sql_query call on database shop and no other tool calls.',
  'For the best customers: name, city, number of orders and revenue, highest revenue first, limit 8, formatted over several lines. Then answer in one short sentence.',
  'For a delete, run the DELETE directly with the id as a literal. Argos asks the user for approval itself. Its rowCount is the number of deleted rows. After the delete, answer with one short sentence saying whether the order is deleted.',
].join(' ');

// eslint-disable-next-line no-control-regex -- matching escape sequences is the point
const SGR = /\u001b\[([0-9;]*)m/gy;

/**
 * Whether the pane has the keyboard: Claude Code draws a plugin pane's left
 * border dim while the prompt has it, and in the accent colour when the pane
 * does. Read from the first row, at the first `│`.
 */
function paneFocused(ansi) {
  const row = ansi.split('\n')[0] ?? '';
  let dim = false;
  for (let i = 0; i < row.length;) {
    SGR.lastIndex = i;
    const m = SGR.exec(row);
    if (m !== null) {
      const codes = m[1] === '' ? ['0'] : m[1].split(';');
      for (let c = 0; c < codes.length; c += 1) {
        const code = codes[c];
        // 38, 48 and 58 carry a colour: `5;n` or `2;r;g;b`, never a dim.
        if (['38', '48', '58'].includes(code)) c += codes[c + 1] === '5' ? 2 : 4;
        else if (code === '0' || code === '22') dim = false;
        else if (code === '2') dim = true;
      }
      i = SGR.lastIndex;
      continue;
    }
    if (row[i] === '│') return !dim;
    i += 1;
  }
  return false;
}

/** Give the pane the keyboard, or with `prompt` hand it back. */
async function focusPane(session, { prompt = false } = {}) {
  const has = async () => paneFocused(await snap(session)) !== prompt;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (await has()) return;
    // Escape is the one key a pane cannot keep: it hands the keyboard back.
    if (prompt) await send(session, 'Escape');
    else {
      await send(session, 'C-x');
      await sleep(100);
      await send(session, 'Tab');
    }
    for (const end = Date.now() + 1500; Date.now() < end;) {
      await sleep(150);
      if (await has()) return;
    }
  }
  throw new Error(`the ${prompt ? 'prompt' : 'pane'} never got the keyboard`);
}

const pad = (n) => String(n).padStart(5, '0');

/** The first `cols` cells of a line, with every colour change kept. */
function cut(line, cols) {
  let left = cols;
  // eslint-disable-next-line no-control-regex -- matching escape sequences is the point
  return line.replace(/\u001b\[[0-9;]*m|[^]/gu, (part) => {
    if (part.length > 2) return part;
    left -= cells(part);
    return left >= 0 ? part : '';
  });
}

async function build() {
  const names = (await readdir(out)).filter((f) => f.endsWith('.ansi')).sort();
  const frames = await Promise.all(names.map((f) => readFile(path.join(out, f), 'utf8')));
  // Drawing a screen once is enough: a hold repeats the same frame.
  const unique = [...new Set(frames)];
  const pngs = unique.map((_, i) => path.join(out, 'u' + pad(i) + '.png'));
  await renderPng(
    unique.map((f) => framePage(f, view)),
    pngs,
    view
  );
  for (const [i, f] of frames.entries())
    await cp(pngs[unique.indexOf(f)], path.join(out, pad(i) + '.png'));
  // The popup up to the prompt, from the last frame that shows it.
  const lines = unique.findLast((f) => f.includes('Approve in the Argos pane')).split('\n');
  const row = lines.findIndex((line) => line.includes('Approval required'));
  const small = { ...view, cols: 104, rows: 7 };
  const part = lines.slice(row, row + 7).map((line) => cut(line, small.cols));
  await renderPng([framePage(part.join('\n'), small)], [popup], small);
  const built = await buildGif(out, gif, { fps: FPS, width: 1440 });
  console.log(
    frames.length + ' frames, ' + (frames.length / FPS).toFixed(1) + ' s, ' + built.bytes + ' bytes'
  );
}

async function shop(home, file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT NOT NULL, city TEXT);
    CREATE TABLE orders(id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id),
      status TEXT NOT NULL, total REAL NOT NULL);
  `);
  const customer = db.prepare('INSERT INTO customers VALUES (?, ?, ?)');
  const order = db.prepare('INSERT INTO orders VALUES (?, ?, ?, ?)');
  const people = 'Ada Bram Chloe Daan Emma Finn Greta Hugo Iris Jonas'.split(' ');
  const cities = ['Utrecht', 'Delft', 'Gent', 'Breda', 'Leiden'];
  people.forEach((name, i) => customer.run(i + 1, name, cities[i % cities.length]));
  for (let i = 1; i <= 60; i++)
    order.run(i, ((i * 7) % 10) + 1, i % 9 ? 'paid' : 'open', 20 + ((i * 37) % 180) + 0.5);
  db.close();

  const runtime = await openRuntime(home);
  const service = createDiagnostics(runtime);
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
  // The choice a person makes at the first start, so the approval goes straight to its review.
  runtime.stores.config.set('security:management', {
    settings: { mode: 'standard', idleMs: 300000 },
  });
  const { signal } = new AbortController();
  const caller = { id: 'demo', channel: 'local', requestId: 'demo', signal, disconnected: signal };
  for (const [name, args] of [
    ['sql_get_schema', {}],
    ['sql_query', { query: "SELECT COUNT(*) AS open_orders FROM orders WHERE status = 'open'" }],
    ['sql_query', { query: 'SELECT city, COUNT(*) AS customers FROM customers GROUP BY city' }],
  ])
    await service.tool(caller, name, { database: row.id, ...args });
  await service.close();
  runtime.close();
}

async function record() {
  installExitHandlers();
  const base = await mkdtemp(path.join(os.tmpdir(), 'argos-'));
  registerCleanup(() => rm(base, { recursive: true, force: true }));
  const project = path.join(base, 'shop');
  const home = path.join(base, '.argos7');
  const configDir = path.join(base, '.claude-capture');
  const pluginDir = path.join(base, '.plugin');
  const mcpFile = path.join(base, '.mcp.json');
  const cli = path.join(repo, 'dist/cli.js');
  for (const dir of [project, home, configDir]) await mkdir(dir, { mode: 0o700 });
  await shop(home, path.join(project, 'shop.sqlite'));
  await cp(path.join(repo, 'plugin'), pluginDir, { recursive: true });
  await writeFile(
    path.join(pluginDir, 'hooks/argos.env.json'),
    JSON.stringify({ node: process.execPath, cli, home })
  );
  const env = sessionEnv({ configDir, dataCopy: project, home: base });
  await writeFile(
    mcpFile,
    JSON.stringify({
      mcpServers: {
        argos: {
          command: process.execPath,
          args: [cli, 'serve', '--managed-home', home],
          env: { ARGOS_CAPTURE_DATA: project, HOME: base },
        },
      },
    })
  );
  const login = JSON.parse(
    await readFile(path.join(os.homedir(), '.claude/.credentials.json'), 'utf8')
  ).claudeAiOauth;
  if (!login || login.expiresAt - Date.now() < 15 * 60000)
    throw Error('Run any Claude Code session first: the access token is about to expire');
  delete login.refreshToken;
  delete login.refreshTokenExpiresAt;
  await writeFile(
    path.join(configDir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: login }),
    { mode: 0o600 }
  );
  await writeFile(
    path.join(configDir, '.claude.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      hasSeenAutoDefaultNotice: true,
      theme: view.theme,
      projects: { [project]: { hasTrustDialogAccepted: true } },
    })
  );
  await writeFile(
    path.join(configDir, 'settings.json'),
    JSON.stringify({ spinnerTipsEnabled: false, theme: view.theme })
  );
  const name = sessionName();
  const session = { name, socket: name, env, dataCopy: project, ...view };
  registerCleanup(() => stopSession(session));
  await run(
    'tmux',
    launchArgv(session, {
      env,
      project,
      pluginDir,
      mcpFile,
      claudeArgs: [
        '--permission-mode',
        'default',
        '--tools',
        '',
        '--allowedTools',
        'mcp__argos__sql_query',
        '--append-system-prompt',
        SYSTEM,
      ],
    })
  );

  const frames = [];
  const wait = (step, match, timeoutMs = 30000) =>
    waitFor(session, (s) => new RegExp(match, 'm').test(s), { step, timeoutMs });
  const hold = async (seconds) => {
    await sleep(400);
    const last = await snap(session);
    for (let i = 0; i < seconds * FPS; i++) frames.push(last);
  };
  /** Records the screen while `work` runs, then keeps at most `most` frames of it. */
  const film = async (work, most) => {
    const seen = [];
    let going = true;
    const camera = (async () => {
      while (going) {
        seen.push(await snap(session));
        await sleep(1000 / FPS);
      }
    })();
    try {
      await work();
    } finally {
      going = false;
      await camera;
    }
    const step = Math.max(1, seen.length / most);
    for (let i = 0; i < seen.length; i += step) frames.push(seen[Math.floor(i)]);
  };
  const write = (text) =>
    film(async () => {
      for (const word of text.split(/(?<= )/)) {
        await type(session, word);
        await sleep(110);
      }
    }, 24);
  const key = async (name, seconds) => {
    await focusPane(session);
    await send(session, name);
    await hold(seconds);
  };

  try {
    await wait('prompt', String.raw`^❯(?! *\d\.)`, 60000);
    await sleep(2500);
    await hold(0.8);
    await write('/argos ');
    await send(session, 'Enter');
    await wait('pane', String.raw`1 Queries`);
    await hold(1);
    await focusPane(session);
    await send(session, '1');
    await wait('rows', String.raw`SELECT customers`);
    await hold(1.5);
    await focusPane(session, { prompt: true });
    await write(ASK);
    await sleep(300);
    await send(session, 'Enter');
    await film(
      () => wait('result', String.raw`SELECT.*customers.*orders|SELECT.*orders.*customers`, 120000),
      20
    );
    await film(() => sleep(6000), 20);
    await wait('rows on screen', String.raw`RESULT .* of 8`);
    await hold(4);
    await focusPane(session);
    await send(session, 'Right');
    await wait('schema', String.raw`TABLES +\d`);
    await hold(2.5);
    await key('Down', 2);
    await key('Left', 1);
    // The delete comes with the pane closed: a popup above the prompt leads to it.
    await focusPane(session, { prompt: true });
    await write('/argos ');
    await send(session, 'Enter');
    await wait('pane closed', 'Argos pane closed');
    await hold(1);
    await write(DELETE);
    await sleep(300);
    await send(session, 'Enter');
    await film(() => wait('popup', 'Approve in the Argos pane', 120000), 20);
    await hold(4);
    await send(session, 'C-x');
    await sleep(100);
    await send(session, 'Tab');
    await hold(0.8);
    await send(session, 'p');
    await wait('approval', 'Review the exact statement');
    await hold(2.5);
    // Without Ctrl+X Tab: the popup has to hand its keys to the pane.
    await send(session, 'v');
    await wait('review', 'approve once');
    await hold(4.5);
    // The review ignores `y` for its first second.
    await sleep(1100);
    await send(session, 'y');
    await film(
      () => wait('done', String.raw`Delete order 2 from shop\.[\s\S]*^● (?!Calling)\S`, 60000),
      16
    );
    await focusPane(session);
    await send(session, '1');
    await wait('the delete in the pane', '1 row changed');
    await hold(4);
    // The last line of the demo has to be true.
    const db = new DatabaseSync(path.join(session.dataCopy, 'shop.sqlite'), { readOnly: true });
    const left = db.prepare('SELECT count(*) AS n FROM orders WHERE id = 2').get().n;
    db.close();
    if (left !== 0) throw Error('The order is still there');
  } catch (error) {
    console.error(error.message + '\n' + (error.lastFrame ?? plain(await snap(session))));
    throw error;
  }
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  for (const [i, frame] of frames.entries())
    await writeFile(path.join(out, pad(i) + '.ansi'), frame.replaceAll(base, '~'));
}

try {
  if (!process.argv.includes('--rebuild')) await record();
} finally {
  await runCleanups();
}
await build();
