import { stripVTControlCharacters } from 'node:util';
import { execFileSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { initialView, type Screen } from '../../../src/ui/model.js';
import { reduce } from '../../../src/ui/reduce.js';
import { runTerminal, terminalKey } from '../../../src/terminal/run.js';
import scenario from '../../fixtures/managed-navigation.json' with { type: 'json' };

// PassThrough.read() can return a single write or several coalesced writes.
function transcript(output: PassThrough) {
  const chunks: Buffer[] = [];
  let chunk: Buffer | null;
  while ((chunk = output.read()) !== null) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

test('terminal keys only move around: nothing in the scenario acts on a query', () => {
  let start = initialView(48, 9);
  for (const screen of scenario.screens)
    start = reduce(start, { type: 'refresh', screen: screen as Screen, items: scenario.records });
  let terminal = start;
  const visited = scenario.keys.map((key) => {
    terminal = terminalKey(terminal, key);
    return terminal.screen;
  });
  expect(new Set(visited)).toEqual(
    new Set(['connections', 'schema', 'queries', 'activity', 'audit', 'approvals'])
  );
  // Only the position, the selection and the focus changed: every list is as it was.
  expect(terminal.items).toEqual(start.items);
});

test('SIGINT during polling restores the terminal and detaches input', async () => {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { columns: 82, rows: 10, isTTY: true });
  const client = {
    serviceId: 'x',
    request: jest.fn(() => new Promise(() => undefined)),
    close: jest.fn(),
  };
  const running = runTerminal(client, { input, output });
  output.columns = 44;
  output.emit('resize');
  input.write('3iabcq');
  process.emit('SIGINT');
  await running;
  expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
  expect(input.listenerCount('data')).toBe(0);
  expect(output.listenerCount('resize')).toBe(0);
  const frames = transcript(output);
  expect(frames).not.toContain('abcq');
  expect(frames).toContain('\x1b[?1049l');
  expect(client.request.mock.calls).toEqual([['changes', null, expect.any(AbortSignal)]]);
});

test('non-TTY prints usage before accessing the service', () => {
  const text = execFileSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(resolve('tests/fixtures/ts-loader.mjs')).href,
      resolve('src/cli.ts'),
      'tui',
      '--managed-home',
      resolve('unused'),
    ],
    { encoding: 'utf8' }
  );
  expect(text).toContain('USAGE');
  expect(text).not.toContain('\x1b');
});

test('renders only projected fields, ignores pasted shortcuts, and exits on raw Ctrl+C', async () => {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: true,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { columns: 52, rows: 10, isTTY: true });
  const request = jest.fn().mockResolvedValue({
    serviceId: 'x',
    sequence: 1,
    kind: 'snapshot',
    connections: [
      { id: 'one', name: 'Demo\x1b[2J', revision: 7, details: ['canary'] },
      { id: 'two', name: 'Extra', revision: 8 },
    ],
  });
  const running = runTerminal({ serviceId: 'x', request, close: jest.fn() }, { input, output });
  await new Promise((resolve) => setImmediate(resolve));
  input.write('\x1bq\x1b[200~q3i\x1b[201~\x1b[B\r\x03');
  await running;
  const text = transcript(output);
  expect(text).toContain('Demo\\u001b[2J');
  expect(text).not.toContain('canary');
  expect(text).toContain('Revision 8');
  expect(input.setRawMode.mock.calls).toEqual([[true], [true]]);
  expect(request).toHaveBeenCalledWith('changes', null, expect.any(AbortSignal));
});

test('a failed refresh restores the screen and drops the underlying error', async () => {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { columns: 52, rows: 10, isTTY: true });
  const request = jest.fn().mockRejectedValue(Error('canary'));
  await expect(
    runTerminal({ serviceId: 'x', request, close: jest.fn() }, { input, output })
  ).rejects.toThrow('Local service disconnected');
  expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
  const frames = transcript(output);
  expect(frames).toContain('\x1b[?1049l');
  expect(frames).not.toContain('canary');
});

test('the terminal shows the same statement and newest result as the pane', async () => {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { columns: 140, rows: 36, isTTY: true });
  const now = Date.now();
  const replies: Record<string, unknown> = {
    changes: {
      serviceId: 'x',
      sequence: 1,
      kind: 'snapshot',
      pendingCount: 0,
      connections: [{ id: 'c1', name: 'shop_db', revision: 1 }],
      approvals: [],
    },
    'pane.overview': {
      strict: false,
      queries: [
        {
          key: 'q1',
          at: now,
          connection: 'shop_db',
          connectionId: 'c1',
          client: 'MCP',
          operation: 'SELECT',
          tables: ['dbo.user_onboarding'],
          status: 'ok',
          rowCount: 1,
          elapsedMs: 54,
          cached: false,
          truncated: false,
          pinned: false,
        },
      ],
      connections: [],
      audit: [],
    },
    'pane.detail': {
      kind: 'query',
      sql: 'SELECT user_email FROM dbo.user_onboarding',
      columns: ['user_email'],
      rows: [['eelco@example.com']],
      rowCount: 1,
      latest: true,
      transformed: [],
    },
  };
  const client = {
    serviceId: 'x',
    request: jest.fn(async (op: string) => replies[op] ?? null),
    close: jest.fn(),
  };
  const running = runTerminal(client, { input, output });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  await settle();
  input.write('1');
  await settle();
  input.write('j');
  await settle();
  input.write('q');
  await running;
  const frames = stripVTControlCharacters(transcript(output));
  expect(frames).toContain('SELECT user_email FROM dbo.user_onboarding');
  expect(frames).toContain('eelco@example.com');
  expect(client.request.mock.calls.map(([op]) => op)).toEqual(
    expect.arrayContaining(['pane.overview', 'pane.detail'])
  );
});

test('an idle terminal writes nothing between polls, so the screen does not blink', async () => {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { columns: 100, rows: 30, isTTY: true });
  const replies: Record<string, unknown> = {
    changes: {
      serviceId: 'x',
      sequence: 1,
      kind: 'snapshot',
      pendingCount: 0,
      connections: [{ id: 'c1', name: 'shop_db', revision: 1 }],
      approvals: [],
    },
    'pane.overview': { strict: false, queries: [], connections: [], audit: [] },
  };
  const client = {
    serviceId: 'x',
    request: jest.fn(async (op: string) => replies[op] ?? null),
    close: jest.fn(),
  };
  const running = runTerminal(client, { input, output });
  await new Promise((resolve) => setTimeout(resolve, 300));
  transcript(output);
  const polls = client.request.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 2300));
  expect(client.request.mock.calls.length).toBeGreaterThan(polls);
  expect(transcript(output)).toBe('');
  input.write('q');
  await running;
}, 10000);
