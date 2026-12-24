/** Dev-only. Runs the compiled `argos tui` in this process against a service in a disposable home. */
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { managementController } from '../../dist/management/controller.js';
import { createManagement } from '../../dist/policy/session.js';
import { handshake, serve } from '../../dist/service/protocol.js';
import { createRouter } from '../../dist/service/router.js';
import { runTerminal } from '../../dist/terminal/run.js';

const CLEAR = '\x1b[H\x1b[2J';
const KEYS = {
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
  enter: '\r',
  escape: '\x1b',
};

/** Starts the terminal. `press` sends keys by name, `shot` returns the settled frame at a height. */
export async function openTui(home, runtime, service, { cols, rows = 24 }) {
  const management = createManagement(runtime, (signal) =>
    managementController(runtime, service, signal)
  );
  const { route } = createRouter(
    'docs',
    runtime.stores,
    undefined,
    management,
    service.approvals,
    service
  );
  const server = createServer((socket) => serve(socket, 'docs', route, () => undefined));
  const path = join(home, 'docs.sock');
  server.listen(path);
  await once(server, 'listening');
  const client = await handshake(createConnection(path));
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode() {},
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: cols, rows });
  let frame = '';
  output.on('data', (chunk) => {
    const text = chunk.toString();
    const at = text.lastIndexOf(CLEAR);
    if (at >= 0) frame = text.slice(at + CLEAR.length);
  });
  const running = runTerminal(client, { input, output });

  /** Waits until nothing has been drawn for a moment. */
  async function settle() {
    let last;
    do {
      last = frame;
      await sleep(120);
    } while (frame !== last);
    return frame;
  }
  const text = () => stripVTControlCharacters(frame).replaceAll('\r\n', '\n');
  async function until(words) {
    const end = Date.now() + 5000;
    while (!text().includes(words)) {
      if (Date.now() > end) throw Error('Never showed ' + words + ':\n' + text());
      await sleep(50);
    }
  }
  async function press(...keys) {
    for (const key of keys) {
      input.write(KEYS[key] ?? key);
      await settle();
    }
  }
  return {
    text,
    frame: () => frame,
    until,
    press,
    /** Moves down to the entry that starts with `label`. */
    async select(label) {
      for (let i = 0; i < 40; i++) {
        if (new RegExp('^ *▎ +' + label, 'm').test(text())) return;
        await press('down');
      }
      throw Error('No entry ' + label + ':\n' + text());
    },
    async shot(height) {
      output.rows = height;
      output.emit('resize');
      return settle();
    },
    async close() {
      input.write('\x03');
      await running.catch(() => undefined);
      client.close();
      await new Promise((resolve) => server.close(resolve));
      management.close();
    },
  };
}
