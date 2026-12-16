import { execFileSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { initialView, type Screen } from '../../../src/ui/model.js';
import { pressAction, reduce, screenCommand } from '../../../src/ui/reduce.js';
import { runTerminal, terminalKey } from '../../../src/terminal/run.js';
import scenario from '../../fixtures/managed-navigation.json' with { type: 'json' };

test('navigation and captured intents match pane presses', () => {
  let start = initialView(48, 9);
  for (const screen of scenario.screens)
    start = reduce(start, { type: 'refresh', screen: screen as Screen, items: scenario.records });
  start = reduce(start, { type: 'draft', value: 'SELECT 1' });
  const bindings: Record<string, string> = {
    j: 'down',
    k: 'up',
    d: 'enter',
    b: 'escape',
    h: 'left',
    l: 'right',
  };
  let pane = start,
    terminal = start;
  const paneTrace = scenario.keys.map((key) => {
    const action = pressAction(pane, 'key:' + (bindings[key] ?? key));
    const intent = screenCommand(pane, key);
    if (action) pane = reduce(pane, action);
    return { view: pane, intent };
  });
  const terminalTrace = scenario.keys.map((key) => {
    const step = terminalKey(terminal, key);
    terminal = step.view;
    return step;
  });
  expect(terminalTrace).toEqual(paneTrace);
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
  const frames = output.read().toString();
  expect(frames).toContain('abcq');
  expect(frames).toContain('\x1b[?1049l');
  expect(client.request).toHaveBeenCalledTimes(1);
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
  input.write('\x1b[200~q3i\x1b[201~\x1b[B\r\x03');
  await running;
  const text = output.read().toString();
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
  const frames = output.read().toString();
  expect(frames).toContain('\x1b[?1049l');
  expect(frames).not.toContain('canary');
});
