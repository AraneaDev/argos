import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { newConnection } from '../../../src/management/connections.js';
import { openStores } from '../../../src/storage/stores.js';
import { handshake, serve, type Session } from '../../../src/service/protocol.js';
import { createRouter, serviceDispatcher } from '../../../src/service/router.js';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'argos-route-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('independent verified sessions share a SQLite snapshot and recover after owner restart', async () => {
  const stores = await openStores(home);
  stores.config.set('revision', 3);
  stores.config.set('connection:abc', {
    ...newConnection('sqlite'),
    name: 'visible',
    enabled: true,
    revision: 1,
    config: { type: 'sqlite', file: 'hidden', select_only: true },
  });
  stores.config.set('connection:def', {
    ...newConnection('sqlite'),
    name: 'disabled',
    enabled: false,
    revision: 2,
  });
  stores.close();
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
import {connectLocal} from './src/service/lifecycle.ts';
import {serviceDispatcher} from './src/service/router.ts';
import {setTimeout as delay} from 'node:timers/promises';
const home=process.argv[1];
const a=await connectLocal(home),b=await connectLocal(home);
const status=await Promise.all([a,b].map(c=>c.request('status',null)));
const reads=await Promise.all([a,b].map(c=>serviceDispatcher(c,3)('sql_list_databases',{})));
a.close();b.close();
await delay(900);
const c=await connectLocal(home);
const refreshed=await c.request('changes',{serviceId:a.serviceId,sequence:3});
c.close();
await delay(900);
console.log(JSON.stringify({status,reads,refreshed}));
`,
      home,
    ],
    {
      env: {
        ...process.env,
        NODE_OPTIONS: '--import=' + pathToFileURL(resolve('tests/fixtures/ts-loader.mjs')).href,
        ARGOS_SERVICE_IDLE_MS: '150',
      },
      timeout: 9000,
    }
  );
  const { status, reads, refreshed } = JSON.parse(stdout);
  expect(status[0].serviceId).toBe(status[1].serviceId);
  expect(status[0].sessionId).toEqual(expect.any(String));
  expect(status[0].sessionId).not.toBe(status[1].sessionId);
  expect(reads[0]).toEqual(reads[1]);
  const connections = [{ id: 'abc', name: 'visible', revision: 1 }];
  expect(JSON.parse(reads[0].content[0].text)).toEqual(connections);
  expect(refreshed.serviceId).not.toBe(status[0].serviceId);
  expect(refreshed).toMatchObject({ kind: 'snapshot', sequence: 3, connections });
});

async function transport(
  route: (session: Session, op: string, input: unknown) => Promise<unknown>
) {
  const path =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + home.split('\\').pop()
      : join(home, 'test.sock');
  let peer: Socket;
  const server = createServer((socket) => {
    peer = socket;
    serve(socket, 'owner', route, () => undefined);
  });
  server.listen(path);
  await once(server, 'listening');
  const socket = createConnection(path);
  const client = await handshake(socket);
  return {
    client,
    socket,
    disconnect: () => peer.destroy(),
    close() {
      socket.destroy();
      server.close();
    },
  };
}

test('rejects stale reads, spoofed roles, writes and management, snapshots on gaps', async () => {
  const stores = await openStores(home);
  stores.config.set('revision', 4);
  const t = await transport(createRouter('owner', stores).route);
  try {
    await expect(serviceDispatcher(t.client, 3)('sql_list_databases', {})).rejects.toThrow(
      /revision/i
    );
    await expect(
      serviceDispatcher(t.client, 4)('sql_query', { query: 'delete' })
    ).rejects.toThrow();
    await expect(t.client.request('status', { channel: 'management' })).rejects.toThrow();
    await expect(t.client.request('approve', { role: 'admin' })).rejects.toThrow();
    await expect(
      t.client.request('changes', { serviceId: 'owner', sequence: 1 })
    ).resolves.toMatchObject({ kind: 'snapshot', sequence: 4 });
    await expect(
      t.client.request('changes', { serviceId: 'owner', sequence: 4 })
    ).resolves.toMatchObject({ kind: 'unchanged' });
  } finally {
    t.close();
    stores.close();
  }
});

test('disconnect during a write aborts work and reports uncertainty without replay', async () => {
  const executions: Session[] = [];
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const t = await transport(async (session) => {
    executions.push(session);
    started();
    await once(session.signal, 'abort');
    return null;
  });
  try {
    const write = t.client.request('write', null);
    await running;
    t.disconnect();
    await expect(write).rejects.toThrow(/outcome unknown/i);
    expect(executions).toHaveLength(1);
    expect(executions[0].signal.aborted).toBe(true);
  } finally {
    t.close();
  }
});

test('cancellation targets a single request on its originating session', async () => {
  const t = await transport(async (session, op) => {
    if (op === 'wait') {
      await once(session.signal, 'abort');
      throw Error('private');
    }
    return session.requestId;
  });
  try {
    const controller = new AbortController();
    const waiting = t.client.request('wait', null, controller.signal);
    const first = await t.client.request('read', null);
    controller.abort();
    await expect(waiting).rejects.toThrow(/cancel/i);
    expect(await t.client.request('read', null)).not.toBe(first);
  } finally {
    t.close();
  }
});

test.each([{ version: 1 }, { channel: 'management' }, { id: 1 }, { id: 0.5 }])(
  'rejects invalid envelopes before dispatch %p',
  async (override) => {
    const calls: Session[] = [];
    const t = await transport(async (session) => {
      calls.push(session);
      return null;
    });
    try {
      await t.client.request('read', null);
      const closed = once(t.socket, 'close');
      t.socket.write(
        JSON.stringify({ version: 2, id: 2, op: 'read', input: null, ...override }) + '\n'
      );
      await closed;
      expect(calls).toHaveLength(1);
      expect(calls[0].channel).toBe('local');
    } finally {
      t.close();
    }
  }
);
