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

test('terminal navigation captures commands without executing them', () => {
  let start = initialView(48, 9);
  for (const screen of scenario.screens)
    start = reduce(start, { type: 'refresh', screen: screen as Screen, items: scenario.records });
  start = reduce(start, { type: 'draft', value: 'SELECT 1' });
  let terminal = start;
  const terminalTrace = scenario.keys.map((key) => {
    const step = terminalKey(terminal, key);
    terminal = step.view;
    return step;
  });
  expect(terminalTrace.flatMap((step) => (step.intent ? [step.intent] : []))).toEqual([
    { type: 'pin', screen: 'queries', id: 'two' },
    { type: 'page', screen: 'queries', id: 'two', direction: 1 },
    { type: 'pin', screen: 'pins', id: 'one' },
    { type: 'page', screen: 'results', id: 'one', direction: 1 },
    { type: 'page', screen: 'results', id: 'one', direction: -1 },
    { type: 'run', screen: 'editor', draft: 'SELECT 1' },
  ]);
  expect(terminalTrace.flatMap((step) => (step.intent ? [step.intent.type] : []))).toEqual(
    scenario.intents
  );
  expect(terminal.draft).toBe('SELECT 1');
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
  expect(client.request.mock.calls).toEqual([
    ['changes', null, expect.any(AbortSignal)],
    ['management.status', null, expect.any(AbortSignal)],
  ]);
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
