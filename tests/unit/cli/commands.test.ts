import { options, resolveCommand, usage } from '../../../src/cli/commands.js';
import { resolve } from 'node:path';

test.each(['help', '--help', '-h'])('%s shows help', (flag) =>
  expect(resolveCommand([flag]).kind).toBe('help')
);
test.each(['version', '--version', '-v'])('%s shows the version', (flag) =>
  expect(resolveCommand([flag]).kind).toBe('version')
);
test.each(['serve', 'tui', 'setup', 'doctor', 'install-plugin'])(
  '%s is advertised and accepts options',
  (kind) => {
    expect(usage()).toContain('argos ' + kind);
    expect(resolveCommand([kind, '--managed-home', resolve('.')])).toEqual({
      kind,
      args: ['--managed-home', resolve('.')],
    });
  }
);
test('opens the terminal when invoked directly', () => {
  expect(resolveCommand([]).kind).toBe('tui');
  expect(resolveCommand(['--managed-home', resolve('.')]).kind).toBe('tui');
  expect(resolveCommand(['serv']).kind).toBe('unknown');
  expect(resolveCommand(['constructor']).kind).toBe('unknown');
});
test.each([
  ['--config'],
  ['--config='],
  ['--config', '--managed-home'],
  ['--config=one', '--config', 'two'],
  ['--managed-home', 'relative'],
  ['--managed-home', resolve('.'), '--managed-home', resolve('two')],
  ['--encrypt'],
  ['--sql', 'invalid'],
])('rejects invalid stdio arguments including %s', (...args) => {
  expect(() => options(args, 'serve')).toThrow();
});
test('legacy mapping accepts both spellings and resolves against the client launch directory', () => {
  for (const args of [['--config', 'legacy.ini'], ['--config=legacy.ini']]) {
    expect(options(args, 'serve').config).toBe(resolve('legacy.ini'));
    expect(() => options(args, 'doctor')).toThrow();
  }
});
