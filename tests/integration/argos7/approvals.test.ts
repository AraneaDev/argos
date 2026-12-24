import { stripVTControlCharacters } from 'node:util';
jest.unmock('sqlite3');
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { newConnection, parseFields } from '../../../src/management/connections.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { managementController } from '../../../src/management/controller.js';
import { loadProfile, queryRequest } from '../../../src/policy/evaluate.js';
import { createManagement } from '../../../src/policy/session.js';
import { handshake, serve, type LocalClient } from '../../../src/service/protocol.js';
import { createRouter, request } from '../../../src/service/router.js';
import { openRuntime } from '../../../src/service/runtime.js';
import { runTerminal } from '../../../src/terminal/run.js';
import { interactive } from '../../../src/ui/security.js';
import type { ReviewPage } from '../../../src/ui/approvals.js';

const canary = 'sensitive-3465',
  password = 'synthetic-management';
let cleanup: () => Promise<void>;
afterEach(async () => cleanup?.());

async function openService(home: string, owner: string) {
  const runtime = await openRuntime(home);
  const service = createDiagnostics(runtime);
  const management = createManagement(runtime, (signal) =>
    managementController(runtime, service, signal)
  );
  const { route } = createRouter(owner, runtime.stores, undefined, management, service.approvals);
  const server = createServer((socket) => serve(socket, owner, route, () => undefined));
  const path =
    process.platform === 'win32' ? '\\\\.\\pipe\\' + home.split('\\').pop() : join(home, 'ui.sock');
  server.listen(path);
  await once(server, 'listening');
  const a = await handshake(createConnection(path)),
    b = await handshake(createConnection(path));
  const shutdown = async () => {
    a.close();
    b.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    management.close();
    await service.close();
    runtime.close();
  };
  return { a, b, runtime, service, shutdown };
}

async function fixture(masked = false, mode = 'standard') {
  const home = mkdtempSync(join(tmpdir(), 'argos-approval-'));
  let current = await openService(home, 'owner');
  const { a, b, runtime, service } = current;
  const reopen = async () => {
    await current.shutdown();
    current = await openService(home, 'restarted');
    return current;
  };
  cleanup = async () => {
    await current.shutdown();
    rmSync(home, { recursive: true, force: true });
  };
  const draft = newConnection('sqlite');
  await service.connections.saveConnection(
    {
      ...draft,
      ...parseFields({ type: 'sqlite', file: ':memory:', select_only: 'false' }, {}),
      enabled: true,
      name: 'Demo',
      policyId: 'developer',
    },
    0
  );
  const row = service.connections.execution(draft.id);
  const params = [canary + '\x1b[2J\u202e', true, null, 2];
  const q = queryRequest(row, loadProfile(runtime.stores.config, 'developer'), {
    session: 'origin',
    client: 'Claude Code',
    path: 'batch',
    statements: [
      { sql: 'SELECT 1' },
      {
        sql:
          'DELETE FROM orders WHERE ' +
          (masked ? 'password' : 'id') +
          ' = ? AND flag = ? AND ref = ? AND n = ?',
        parameters: params,
      },
    ],
    options: { transaction: true },
  });
  const auth = mode !== 'standard';
  await interactive(a, 'setup', { mode, idleMs: 60000 }, async () =>
    auth ? { newPassword: password } : {}
  );
  await interactive(b, 'login', null, async () => (auth ? { password } : {}));
  const origin = new AbortController();
  const post = () => service.approvals.awaitDecision(q, origin.signal);
  const pending = async () => (await request(a, 'changes', null)).approvals!;
  const inspect = async (client: LocalClient, id: string, width = 120, height = 50, answer = {}) =>
    (await interactive(client, 'approval-inspect', { id, width, height }, async (challenge) => {
      expect(JSON.stringify(challenge)).not.toContain(canary);
      return answer;
    })) as ReviewPage;
  const approve = (client: LocalClient, id: string, token: string, answer = {}) =>
    interactive(client, 'approval-approve', { id, token }, async (challenge) => {
      expect(JSON.stringify(challenge)).not.toContain(canary);
      return answer;
    });
  return {
    reopen,
    a,
    b,
    runtime,
    service,
    row,
    q,
    params,
    origin,
    post,
    pending,
    inspect,
    approve,
  };
}

test('two reviewers race for the same immutable batch, only one receives an acceptance', async () => {
  const { a, b, runtime, params, q, post, pending, inspect, approve } = await fixture();
  let executedBatches = 0;
  const wait = post().then((ok) => {
    if (ok) executedBatches++;
  });
  params[0] = 'changed';
  expect(Object.isFrozen(q.statements[1].parameters)).toBe(true);
  const list = await pending();
  expect(list).toHaveLength(1);
  const { id } = list[0];
  const reply = await request(b, 'changes', { serviceId: 'owner', sequence: 1 });
  expect(reply.approvals).toEqual(list);
  expect(JSON.stringify(reply)).not.toMatch(/sensitive|origin|orders|transaction/);
  const first = await inspect(a, id),
    second = await inspect(b, id);
  expect(first.count).toBe(1);
  const text = first.lines.join('\n');
  expect(text).toContain(canary + '\\u001b[2J\\u202e');
  for (const hidden of ['changed', '\x1b', '\u202e']) expect(text).not.toContain(hidden);
  for (const value of [
    'SELECT 1',
    'DELETE FROM orders',
    'transaction',
    'true',
    'null',
    'Developer',
    'Claude Code',
    'origin',
    'Demo',
  ])
    expect(text).toContain(value);
  await expect(approve(a, id, second.token)).rejects.toThrow();
  const results = await Promise.allSettled([
    approve(a, id, first.token),
    approve(b, id, second.token),
  ]);
  const acceptedDecisions = results.filter((item) => item.status === 'fulfilled').length;
  await wait;
  expect([acceptedDecisions, executedBatches]).toEqual([1, 1]);
  await expect(approve(a, id, first.token)).rejects.toThrow();
  const audit = JSON.stringify(runtime.stores.config.entries('audit:'));
  expect(audit).toContain(id);
  expect(audit).not.toContain(canary);
  expect(await pending()).toEqual([]);
});

test('paging cannot skip a page or reuse an earlier token and closing a pane leaves denial available', async () => {
  const { a, b, post, pending, inspect, approve } = await fixture();
  const wait = post();
  const [{ id }] = await pending();
  await expect(inspect(a, id, 8, 2)).rejects.toThrow();
  const first = await inspect(a, id, 32, 6);
  expect(first.count).toBeGreaterThan(1);
  await expect(approve(a, id, first.token)).rejects.toThrow();
  const next = () =>
    request(a, 'management.read', {
      operation: 'approval-next',
      input: { id, token: first.token },
    });
  await next();
  await expect(next()).rejects.toThrow();
  a.close();
  await interactive(b, 'approval-deny', { id }, async () => ({}));
  await expect(wait).resolves.toBe(false);
});

test.each(['cancel', 'rotation', 'shutdown', 'timeout'])(
  '%s rejects a pending batch and invalidates a prepared confirmation',
  async (reason) => {
    const { a, service, origin, post, pending, inspect, row } = await fixture();
    if (reason === 'timeout')
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      let calls = 0;
      const wait = post().then((ok) => {
        if (ok) calls++;
      });
      const [{ id, deadline }] = await pending();
      const { token } = await inspect(a, id);
      const challenge = await request(a, 'management.prepare', {
        operation: 'approval-approve',
        input: { id, token },
      });
      if (reason === 'cancel') origin.abort();
      if (reason === 'rotation') service.invalidate([row.id]);
      if (reason === 'shutdown') await service.close();
      if (reason === 'timeout') jest.advanceTimersByTime(deadline - Date.now() + 1);
      await expect(
        request(a, 'management.confirm', { id: challenge.id, confirmed: true })
      ).rejects.toThrow();
      await wait;
      expect(calls).toBe(0);
      expect(await pending()).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  }
);

test.each(['standard', 'protected'])(
  'masked input never enters the queue in %s mode',
  async (mode) => {
    const { post, pending } = await fixture(true, mode);
    await expect(post()).resolves.toBe(false);
    expect(await pending()).toEqual([]);
  }
);

function terminal(client: LocalClient, target?: string, rows = 24) {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80, rows });
  let all = '';
  output.on('data', (data) => (all += data.toString()));
  const running = runTerminal(client, { input, output }, target ? { target } : undefined);
  const last = () => stripVTControlCharacters(all.split('\x1b[2J').pop()!);
  const wait = async (text: string) => {
    for (let i = 0; i < 300; i++) {
      if (last().includes(text)) return;
      await delay(10);
    }
    throw Error('Missing ' + text + ' in ' + last());
  };
  return {
    wait,
    done: running,
    send: (text: string) => input.write(text),
    last,
    output,
    stop: async () => {
      input.write('\x03');
      await running;
    },
  };
}

test('standalone notification, protected paging, pasted keys, resize, approval and clearing', async () => {
  const { a, post } = await fixture();
  const ui = terminal(a);
  try {
    await ui.wait('Demo');
    const wait = post();
    await ui.wait('Approval required');
    expect(ui.last()).toContain('v: review');
    expect(ui.last()).toContain('n: deny');
    expect(ui.last()).not.toContain(canary);
    ui.send('y\r\x1b[200~vnay\x1b[201~');
    expect(ui.last()).toContain('Approval required');
    expect(ui.last()).toContain('SELECT, DELETE (2 statements) on Demo');
    expect(ui.last()).toContain('Asked by Claude Code');
    expect(ui.last()).toMatch(/expires in [12]:\d\d/);
    ui.output.rows = 9;
    ui.output.emit('resize');
    ui.send('v');
    await ui.wait('Review request 1/');
    ui.send('y\x1b[200~jjjjyyyy\x1b[201~');
    expect(ui.last()).toContain('Review request 1/');
    expect(ui.last()).not.toContain('approve once');
    ui.send('j');
    await ui.wait('Review request 2/');
    ui.output.rows = 40;
    ui.output.emit('resize');
    await ui.wait('Deny request');
    expect(ui.last()).not.toContain(canary);
    ui.send('d');
    await ui.wait(canary);
    expect(ui.last()).toContain('y: approve once');
    expect(ui.last()).not.toContain('\u202e');
    // A key typed for something else as the review appears does not approve it.
    ui.send('y');
    await delay(50);
    expect(ui.last()).toContain('y: approve once');
    // Neither does a sentence, nor a key that is held, also when its repeat starts late.
    await delay(600);
    ui.send('y');
    await delay(50);
    expect(ui.last()).toContain('y: approve once');
    for (const key of 'erify that every yyyyyyyyyyyyyyyyyyyyyyyy') {
      ui.send(key);
      await delay(40);
    }
    expect(ui.last()).toContain('y: approve once');
    await delay(1050);
    ui.send('y');
    await expect(wait).resolves.toBe(true);
    await ui.wait('Approved once');
    expect(ui.last()).not.toContain(canary);
  } finally {
    await ui.stop();
  }
}, 12000);

test('local handoff can deny without disclosure, and a pending review does not discard an unfinished form', async () => {
  const { a, b, post, pending } = await fixture();
  const wait = post();
  const [{ id }] = await pending();
  const ui = terminal(a, 'sqlite'),
    pane = terminal(b, 'approval-deny:' + id);
  try {
    await ui.wait('Approval required');
    ui.send('b');
    await ui.wait('Save offline');
    await ui.wait('approvals (1)');
    ui.send('a');
    await ui.wait('DELETE (2 statements) on Demo  ');
    ui.send('d');
    await ui.wait('Review request');
    ui.send('q');
    await ui.wait('Save offline');
    await pane.wait('y: confirm');
    expect(pane.last()).not.toContain(canary);
    pane.send('y');
    await expect(wait).resolves.toBe(false);
    // A terminal opened for one request closes after the decision.
    await pane.done;
  } finally {
    await ui.stop();
    await pane.stop();
  }
}, 10000);

test('resizing during a password prompt cannot send a large page to a smaller terminal', async () => {
  const { a, post, pending } = await fixture(false, 'strict');
  void post();
  const [{ id }] = await pending();
  const ui = terminal(a, 'approval:' + id);
  try {
    await ui.wait('Management password');
    ui.output.columns = 40;
    ui.output.rows = 9;
    ui.output.emit('resize');
    ui.send(password + '\r');
    await ui.wait('Cancelled');
    expect(ui.last()).not.toContain(canary);
  } finally {
    await ui.stop();
  }
});

test.each(['standard', 'protected'])(
  'a new terminal goes to the review without an empty sign-in, and %s keeps its password',
  async (mode) => {
    const { a, post, pending } = await fixture(false, mode);
    const wait = post();
    const [{ id }] = await pending();
    await request(a, 'management.lock', null);
    const ui = terminal(a, 'approval:' + id, 40);
    try {
      if (mode === 'protected') {
        await ui.wait('Sign in');
        expect(ui.last()).not.toContain(canary);
        ui.send('d');
        await ui.wait('y: confirm');
        ui.send('y');
        await ui.wait('Management password');
        ui.send(password + '\r');
      }
      await ui.wait(canary);
      await delay(1050);
      ui.send('y');
      await expect(wait).resolves.toBe(true);
      await ui.done;
    } finally {
      await ui.stop();
    }
  }
);

test('strict asks for the password twice, and shows no yes or no page around the review', async () => {
  const { a, post, pending } = await fixture(false, 'strict');
  const wait = post();
  const [{ id }] = await pending();
  const ui = terminal(a, 'approval:' + id, 40);
  try {
    await ui.wait('Management password');
    expect(ui.last()).not.toContain(canary);
    ui.send(password + '\r');
    await ui.wait(canary);
    await delay(1050);
    ui.send('y');
    await ui.wait('Management password');
    expect(ui.last()).not.toContain(canary);
    ui.send(password + '\r');
    await expect(wait).resolves.toBe(true);
    await ui.done;
  } finally {
    await ui.stop();
  }
});

test('a remote lock erases input while leaving the originating batch pending', async () => {
  const { a, b, post, pending } = await fixture();
  void post();
  const [{ id }] = await pending();
  const ui = terminal(a, 'approval:' + id);
  try {
    await ui.wait(canary);
    await request(b, 'management.lock', null);
    await ui.wait('Management locked');
    expect(ui.last()).not.toContain(canary);
    expect(await pending()).toHaveLength(1);
  } finally {
    await ui.stop();
  }
});

test('strict approval consumes the reviewed page even on a failed fresh challenge', async () => {
  const { a, post, pending, inspect, approve } = await fixture(false, 'strict');
  const wait = post();
  const [{ id }] = await pending();
  const first = await inspect(a, id, 120, 50, { password });
  await expect(approve(a, id, first.token)).rejects.toThrow();
  await expect(approve(a, id, first.token, { password })).rejects.toThrow();
  const next = await inspect(a, id, 120, 50, { password });
  await approve(a, id, next.token, { password });
  await expect(wait).resolves.toBe(true);
});

test('actual credential rotation ends the whole wait with no execution', async () => {
  const { a, service, runtime, inspect, pending, approve, origin } = await fixture();
  const { connections, references, approvals } = service;
  const ref = await references.createCredential(
    'Jump',
    'ssh',
    { provider: 'ssh-agent' },
    connections.revision()
  );
  const draft = newConnection('postgresql');
  Object.assign(draft, {
    name: 'Staging',
    enabled: true,
    policyId: 'developer',
    credentials: { ssh: ref },
  });
  Object.assign(draft.config, {
    host: 'db',
    database: 'app',
    username: 'reader',
    ssh_host: 'jump',
    ssh_username: 'operator',
    select_only: false,
  });
  await connections.saveConnection(draft, connections.revision());
  const q = queryRequest(
    connections.execution(draft.id),
    loadProfile(runtime.stores.config, 'developer'),
    {
      path: 'batch',
      client: 'MCP',
      session: 'real-origin',
      statements: [{ sql: 'SELECT 1' }, { sql: 'DELETE FROM orders' }],
    }
  );
  const wait = approvals.awaitDecision(q, origin.signal);
  const [{ id }] = await pending();
  const { token } = await inspect(a, id);
  const next = await references.createCredential(
    'New',
    'ssh',
    { provider: 'environment', name: 'ARGOS_NO_VALUE' },
    connections.revision()
  );
  await references.replaceReference(ref.id, connections.revision(), next);
  await expect(wait).resolves.toBe(false);
  await expect(approve(a, id, token)).rejects.toThrow();
});

test('mutating a caller-owned parameter after review cannot transfer approval', async () => {
  const { a, q, origin, service, inspect, pending, approve } = await fixture();
  const mutable = structuredClone(q);
  const wait = service.approvals.awaitDecision(mutable, origin.signal);
  const [{ id }] = await pending();
  const { token } = await inspect(a, id);
  Reflect.set(mutable.statements[1].parameters, 0, 'changed');
  await expect(approve(a, id, token)).rejects.toThrow();
  await expect(wait).resolves.toBe(false);
});

test('connection state is checked again even if an invalidation was missed', async () => {
  const { a, runtime, row, post, inspect, pending, approve } = await fixture();
  const wait = post();
  const [{ id }] = await pending();
  const { token } = await inspect(a, id);
  runtime.stores.config.set('connection:' + row.id, { ...row, policyId: 'read-only' });
  await expect(approve(a, id, token)).rejects.toThrow();
  await expect(wait).resolves.toBe(false);
});

test('failure writing the separate approval audit cannot grant execution', async () => {
  const { a, runtime, post, inspect, pending, approve } = await fixture();
  const wait = post();
  const [{ id }] = await pending();
  const { token } = await inspect(a, id);
  const store = runtime.stores.config;
  const set = store.set.bind(store);
  const spy = jest.spyOn(store, 'set').mockImplementation((key, value) => {
    if (key.startsWith('audit:') && (value as { action: string }).action === 'approval')
      throw Error('Full');
    return set(key, value);
  });
  try {
    await expect(approve(a, id, token)).rejects.toThrow();
    await expect(wait).resolves.toBe(false);
  } finally {
    spy.mockRestore();
  }
});

test('reopening the same store after shutdown restores no pending requests or review tokens', async () => {
  const { a, post, pending, inspect, approve, reopen } = await fixture();
  const wait = post();
  const [{ id }] = await pending();
  const { token } = await inspect(a, id);
  const reopened = await reopen();
  await expect(wait).resolves.toBe(false);
  await expect(
    request(reopened.a, 'changes', { serviceId: 'owner', sequence: 1 })
  ).resolves.toMatchObject({
    serviceId: 'restarted',
    kind: 'snapshot',
    connections: [{ name: 'Demo' }],
    approvals: [],
  });
  await interactive(reopened.a, 'login', null, async () => ({}));
  await expect(approve(reopened.a, id, token)).rejects.toThrow();
});

test.each(['approve', 'deny'])(
  'leaving management after %s clears the public badge and row on an unchanged poll',
  async (decision) => {
    const { a, b, post } = await fixture();
    const wait = post();
    const ui = terminal(a, undefined, 40);
    try {
      await ui.wait('Approval required');
      ui.send('a');
      await ui.wait('v: review');
      if (decision === 'approve') {
        ui.send('v');
        await ui.wait(canary);
        await delay(1050);
      } else {
        ui.send('v');
        await ui.wait(canary);
        ui.send('n');
        await ui.wait('Deny request');
        ui.send('jd');
        await ui.wait('y: confirm');
      }
      ui.send('y');
      await expect(wait).resolves.toBe(decision === 'approve');
      if (decision === 'deny') {
        await ui.wait('Denied');
        ui.send('q');
      }
      await expect(
        request(b, 'changes', { serviceId: 'owner', sequence: 1 })
      ).resolves.toMatchObject({ kind: 'unchanged', approvals: [] });
      await ui.wait('no approvals waiting');
      expect(ui.last()).toContain('No entries');
      expect(ui.last()).not.toContain('v: review');
    } finally {
      await ui.stop();
    }
  }
);

test.each(['expiry', 'withdrawal', 'another reviewer'])(
  '%s removes stale private decision controls',
  async (reason) => {
    const { a, b, origin, post, pending } = await fixture();
    const wait = post();
    const [{ id, deadline }] = await pending();
    const ui = terminal(a, 'approval:' + id, 40);
    try {
      await ui.wait(canary);
      if (reason === 'another reviewer') {
        await interactive(b, 'approval-deny', { id }, async () => ({}));
      } else if (reason === 'expiry') jest.spyOn(Date, 'now').mockReturnValue(deadline + 1);
      else origin.abort();
      await ui.wait('▎  Back');
      await expect(wait).resolves.toBe(false);
      expect(ui.last()).toContain('Approvals');
      expect(ui.last()).not.toMatch(/Review request|Deny request|approve once/);
      expect(ui.last()).not.toContain(canary);
    } finally {
      jest.restoreAllMocks();
      await ui.stop();
    }
  }
);

test('withdrawal during a password prompt discards the rest of the input before resuming the queue', async () => {
  const { a, origin, post, pending } = await fixture(false, 'strict');
  const wait = post();
  const [{ id }] = await pending();
  const ui = terminal(a, 'approval-deny:' + id);
  try {
    await ui.wait('y: confirm');
    ui.send('y');
    await ui.wait('Management password');
    ui.send('unfinished');
    origin.abort();
    await ui.wait('Request ended · press Enter');
    ui.send('q' + canary);
    expect(ui.last()).toContain('Request ended · press Enter');
    expect(ui.last()).not.toContain(canary);
    ui.send('\r');
    await ui.wait('No pending requests');
    await expect(wait).resolves.toBe(false);
  } finally {
    await ui.stop();
  }
});

test('concurrent requests in one session retain their own review ID through decision and execution', async () => {
  const { a, b, service, row, origin, inspect, pending, approve, runtime } = await fixture();
  const submit = (table: string) =>
    service.execution.execute(
      service.execution.prepare(row.id, {
        session: 'origin',
        client: 'Claude Code',
        path: 'query',
        statements: [{ sql: 'CREATE TABLE ' + table + ' (id INTEGER)' }],
        options: {},
      }),
      origin.signal
    );
  const outcomes = Promise.allSettled([submit('first_table'), submit('second_table')]);
  const [first, second] = await pending();
  expect(first.id).not.toBe(second.id);
  const review = await inspect(a, first.id);
  expect(review.lines.join(' ')).toContain(first.id);
  expect(review.lines.join(' ')).toContain('first_table');
  await interactive(b, 'approval-deny', { id: second.id }, async () => ({}));
  await approve(a, first.id, review.token);
  expect((await outcomes).map((o) => o.status)).toEqual(['fulfilled', 'rejected']);
  const events = runtime.stores.config.entries<{
    action: string;
    decision: string;
    request: string;
  }>('audit:');
  const decisions = (id: string) =>
    events
      .filter(([, event]) => event.request === id)
      .map(([, event]) => event.action + ' ' + event.decision)
      .sort();
  expect(decisions(first.id)).toEqual([
    'approval approved',
    'execution authorized',
    'execution completed',
  ]);
  expect(decisions(second.id)).toEqual(['approval denied', 'execution refused']);
  expect(JSON.stringify(events)).not.toMatch(/first_table|second_table/);
});

test('a popup waits for input to finish, denial needs confirmation, and the draft survives', async () => {
  const { a, post, pending } = await fixture();
  const ui = terminal(a, 'sqlite');
  try {
    await ui.wait('Save offline');
    ui.send('\r');
    await ui.wait('enter: OK');
    const decision = post();
    await delay(1200);
    expect(ui.last()).toContain('enter: OK');
    expect(ui.last()).not.toContain('Approval required');
    ui.send('New name\r');
    await ui.wait('Approval required');
    expect(ui.last()).not.toContain(canary);
    ui.send('n');
    await ui.wait('y: confirm');
    expect(await pending()).toHaveLength(1);
    ui.send('y');
    await expect(decision).resolves.toBe(false);
    await ui.wait('New name');
  } finally {
    await ui.stop();
  }
}, 12000);

test('a popup disappears after another client decides without switching tabs', async () => {
  const { a, b, post, pending } = await fixture();
  const ui = terminal(a);
  try {
    await ui.wait('Demo');
    ui.send('1');
    await ui.wait('1 Queries');
    const decision = post();
    await ui.wait('Approval required');
    const [{ id }] = await pending();
    await interactive(b, 'approval-deny', { id }, async () => ({}));
    await expect(decision).resolves.toBe(false);
    await ui.wait('1 Queries');
    expect(ui.last()).not.toContain('Approval required');
  } finally {
    await ui.stop();
  }
}, 12000);
