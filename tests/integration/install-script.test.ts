/**
 * Runs the real install.sh against small fake releases.
 *
 * Every run gets a temporary HOME, a stub `claude` first on PATH, and its own session, so it
 * cannot reach a real installation or a terminal. Nothing here uses the network.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const installer = resolve(__dirname, '../../install.sh');
// Set INSTALL_SHELL to run the same tests under another shell, for example dash.
const shell = process.env.INSTALL_SHELL ?? 'sh';
const recovery = 'https://argos.aranea.dev/install.html#if-encryption-setup-stops-early';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'argos-install-')));
afterAll(() => rmSync(root, { recursive: true, force: true }));
jest.setTimeout(30000);

function executable(path: string, lines: string[]) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, ['#!/bin/sh', ...lines, ''].join('\n'));
  chmodSync(path, 0o755);
}

interface ReleaseOptions {
  name?: string;
  dependencies?: Record<string, string>;
  reports?: string;
  /** Pack a native module that does not load, as npm leaves it when install scripts are blocked. */
  noBinary?: boolean;
  /** Pack no native module at all, so a lookup can only succeed outside the release. */
  noModule?: boolean;
}

/** Build a release directory: one dependency-free package and its checksums. */
function release(version: string, options: ReleaseOptions = {}) {
  const dir = join(root, options.name ?? `release-${version}`);
  const source = join(dir, 'source');
  // Children that read their input would hang on a pipe, so `cat` proves they get none.
  executable(join(source, 'package/bin/argos'), [
    '[ "$1" = setup ] || cat',
    'echo "argos $*" >> "$HOME/calls"',
    'case "$1" in',
    `  version) echo "Argos v${options.reports ?? version}" ;;`,
    '  setup)',
    '    [ -t 0 ] && [ -t 1 ] || exit 1',
    '    mkdir -p "$HOME/.argos7"',
    '    if [ -n "${FAKE_SETUP_STOPS-}" ]; then printf pending > "$HOME/.argos7/storage.kdf"; exit 1; fi',
    '    echo data > "$HOME/.argos7/argos.db"',
    '    echo v1:0 > "$HOME/.argos7/storage.kdf" ;;',
    '  doctor) printf \'{"service":"%s"}\\n\' "${FAKE_SERVICE:-failed}" ;;',
    '  install-plugin) exit "${FAKE_PANE_EXIT:-0}" ;;',
    'esac',
  ]);
  const native = join(source, 'package/node_modules/sqlite3');
  if (!options.noModule) {
    mkdirSync(native, { recursive: true });
    writeFileSync(join(native, 'package.json'), '{"name":"sqlite3","version":"6.0.1"}');
    writeFileSync(
      join(native, 'index.js'),
      options.noBinary ? 'throw Error("Could not locate the bindings file.")' : ''
    );
  } else mkdirSync(source + '/package', { recursive: true });
  writeFileSync(
    join(source, 'package/package.json'),
    JSON.stringify({
      name: 'argos-mcp',
      version,
      bin: { argos: 'bin/argos' },
      dependencies: options.noModule ? {} : { sqlite3: '6.0.1', ...options.dependencies },
      ...(options.noModule ? {} : { bundleDependencies: ['sqlite3'] }),
    })
  );
  const file = `argos-mcp-${version}.tgz`;
  execFileSync('tar', ['-czf', join(dir, file), '-C', source, 'package']);
  const sum = createHash('sha256')
    .update(readFileSync(join(dir, file)))
    .digest('hex');
  writeFileSync(join(dir, 'SHA256SUMS'), `${'0'.repeat(64)}  install.sh\n${sum}  ${file}\n`);
  return dir;
}

// Only these and the system directories, because a real argos on PATH would change the output.
const tools = join(root, 'tools');
mkdirSync(tools);
for (const name of ['node', 'npm'])
  symlinkSync(
    execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim(),
    join(tools, name)
  );
const systemPath = `${tools}:/usr/bin:/bin`;

const first = release('1.0.0');
const second = release('1.1.0');

interface RunOptions {
  base?: string;
  args?: string[];
  env?: Record<string, string>;
  command?: [string, ...string[]];
  input?: string;
  /** Leave the pipe open after the input, as a slow download would. */
  hold?: boolean;
  started?: (pid: number) => void;
}

/** A temporary HOME with its own stubs. */
function sandbox(name = 'home') {
  const base = mkdtempSync(join(root, 'case-'));
  const home = join(base, name);
  const stubs = join(base, 'stubs');
  mkdirSync(home);
  executable(join(stubs, 'claude'), [
    'cat',
    'echo "claude $*" >> "$HOME/calls"',
    'if [ -n "${FAKE_CLAUDE_ERROR-}" ]; then echo "$FAKE_CLAUDE_ERROR" >&2; exit 1; fi',
  ]);
  const share = join(home, '.local/share');
  const bin = join(share, 'argos7/node_modules/.bin/argos');
  const link = join(home, '.local/bin/argos');
  const storage = join(home, '.argos7');

  const run = (options: RunOptions = {}) =>
    new Promise<{ code: number | null; out: string; err: string }>((done, fail) => {
      const [command, ...args] = options.command ?? [shell, installer, ...(options.args ?? [])];
      const child = spawn(command, args, {
        cwd: base,
        // A new session has no controlling terminal, so /dev/tty cannot be opened.
        detached: true,
        env: {
          HOME: home,
          PATH: `${stubs}:${systemPath}`,
          ARGOS_RELEASE_BASE: options.base ?? first,
          npm_config_offline: 'true',
          npm_config_update_notifier: 'false',
          ...options.env,
        },
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (data) => (out += data));
      child.stderr.on('data', (data) => (err += data));
      child.stdin.on('error', () => undefined);
      const timer = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), 25000);
      child.on('error', fail);
      child.on('close', (code) => {
        clearTimeout(timer);
        done({ code, out, err });
      });
      if (options.input !== undefined) child.stdin.write(options.input);
      if (!options.hold) child.stdin.end();
      if (child.pid) options.started?.(child.pid);
    });

  return {
    home,
    stubs,
    share,
    bin,
    link,
    storage,
    run,
    calls: () => (existsSync(join(home, 'calls')) ? readFileSync(join(home, 'calls'), 'utf8') : ''),
    version: () =>
      execFileSync(link, ['version'], {
        env: { HOME: home, PATH: process.env.PATH },
        input: '',
        encoding: 'utf8',
      }).trim(),
    ready: () => {
      mkdirSync(storage, { mode: 0o700 });
      writeFileSync(join(storage, 'argos.db'), 'data');
    },
  };
}

describe('install.sh', () => {
  it('installs a new version and links it', async () => {
    const box = sandbox();
    const result = await box.run();
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(readlinkSync(box.link)).toBe(box.bin);
    expect(box.version()).toBe('Argos v1.0.0');
    expect(readdirSync(box.share)).toEqual(['argos7']);
    expect(result.out).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect(result.out).toContain(
      process.platform === 'darwin' ? '~/.zprofile, or' : '~/.bashrc, or your shell'
    );
    expect(result.out).toContain(`  ${box.link} setup --encrypt\n`);
  });

  it('leaves out the PATH line when the directory is on PATH', async () => {
    const box = sandbox();
    const PATH = `${box.stubs}:${systemPath}:${dirname(box.link)}`;
    const result = await box.run({ env: { PATH } });
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('export PATH');
  });

  it('works when piped to the shell, and no child reads the pipe', async () => {
    const box = sandbox();
    box.ready();
    const result = await box.run({
      command: [shell],
      input: readFileSync(installer, 'utf8'),
      hold: true,
    });
    expect(result.code).toBe(0);
    expect(box.calls()).toContain('claude mcp add');
    expect(box.version()).toBe('Argos v1.0.0');
  });

  it('does not connect Claude Code before storage exists', async () => {
    const box = sandbox();
    const result = await box.run();
    expect(result.code).toBe(0);
    expect(box.calls()).not.toMatch(/mcp add|install-plugin|setup/);
    expect(result.out).toContain('argos setup --encrypt');
    expect(result.out).toContain('run this installer again to connect Claude Code');
    expect(existsSync(box.storage)).toBe(false);
  });

  it('connects Claude Code when the home is ready', async () => {
    const box = sandbox();
    box.ready();
    const result = await box.run();
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(box.calls()).toContain(`claude mcp add argos --scope user -- ${box.bin} serve\n`);
    expect(box.calls()).toContain('argos install-plugin --execute\n');
    expect(result.out).toContain(`Run ${box.link} to open it.`);
    expect(result.out).toContain('Restart Claude Code and open /argos.');
  });

  it('keeps an existing registration', async () => {
    const box = sandbox();
    box.ready();
    const result = await box.run({
      env: { FAKE_CLAUDE_ERROR: 'MCP server argos already exists in user config' },
    });
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('kept');
    expect(box.calls()).not.toMatch(/mcp (remove|get)/);
    expect(box.calls()).toContain('install-plugin --execute');
  });

  it('warns with the command when Claude Code refuses the registration', async () => {
    const box = sandbox();
    box.ready();
    const result = await box.run({ env: { FAKE_CLAUDE_ERROR: 'something broke' } });
    expect(result.code).toBe(0);
    expect(result.err).toContain('something broke');
    expect(result.err).toContain(`claude mcp add argos --scope user -- "${box.bin}" serve`);
  });

  it('warns with the command when the pane cannot be installed', async () => {
    const box = sandbox();
    box.ready();
    const result = await box.run({ env: { FAKE_PANE_EXIT: '1' } });
    expect(result.code).toBe(0);
    expect(result.err).toMatch(/^warning: /m);
    expect(result.err).toContain('argos install-plugin --execute');
    expect(result.out).not.toContain('/argos.');
  });

  it('skips Claude Code with --no-claude', async () => {
    const box = sandbox();
    box.ready();
    const result = await box.run({ args: ['--no-claude'] });
    expect(result.code).toBe(0);
    expect(box.calls()).not.toMatch(/claude|install-plugin/);
    expect(result.out).not.toContain('Claude Code');
  });

  it('updates and keeps the home', async () => {
    const box = sandbox();
    box.ready();
    const data = Buffer.from([0, 1, 2, 255]);
    writeFileSync(join(box.storage, 'argos.db'), data);
    await box.run();
    const result = await box.run({ base: second });
    expect(result.code).toBe(0);
    expect(box.version()).toBe('Argos v1.1.0');
    expect(readFileSync(join(box.storage, 'argos.db'))).toEqual(data);
    expect(readdirSync(box.storage)).toEqual(['argos.db']);
    expect(readdirSync(box.share)).toEqual(['argos7']);
    expect(result.out).not.toContain('old version');
  });

  it('says when the old version may still be running', async () => {
    const box = sandbox();
    box.ready();
    await box.run();
    const same = await box.run({ env: { FAKE_SERVICE: 'passed' } });
    expect(same.code).toBe(0);
    expect(box.version()).toBe('Argos v1.0.0');
    expect(same.out).not.toContain('old version');
    const update = await box.run({ base: second, env: { FAKE_SERVICE: 'passed' } });
    expect(update.code).toBe(0);
    expect(update.out).toContain('old version');
  });

  it('notices a running service by its socket', async () => {
    const box = sandbox();
    box.ready();
    await box.run();
    const server = createServer();
    await new Promise<void>((done) => server.listen(join(box.storage, 'service.sock'), done));
    try {
      const result = await box.run({ base: second });
      expect(result.out).toContain('old version');
    } finally {
      await new Promise((done) => server.close(done));
    }
  });

  it('refuses a wrong checksum and keeps the old version', async () => {
    const box = sandbox();
    await box.run();
    const bad = release('1.2.0', { name: 'bad-sum' });
    writeFileSync(join(bad, 'SHA256SUMS'), `${'a'.repeat(64)}  argos-mcp-1.2.0.tgz\n`);
    const result = await box.run({ base: bad });
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/^error: .*checksum/im);
    expect(box.version()).toBe('Argos v1.0.0');
    expect(readdirSync(box.share)).toEqual(['argos7']);
  });

  it.each([
    ['npm fails', { dependencies: { gone: 'file:./gone.tgz' } }, /npm/],
    ['the new version does not start', { reports: '9.9.9' }, /1\.2\.0/],
    ['its native module does not load', { noBinary: true }, /bindings file[^]*install scripts/],
  ])('keeps the old version when %s', async (why, options, message) => {
    const box = sandbox();
    await box.run();
    const bad = release('1.2.0', { name: `bad ${why}`, ...options });
    const result = await box.run({ base: bad });
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/^error: /m);
    expect(result.err).toMatch(message);
    expect(box.version()).toBe('Argos v1.0.0');
    expect(readdirSync(box.share)).toEqual(['argos7']);
  });

  it('does not accept a SQLite driver from outside the installed version', async () => {
    const box = sandbox();
    await box.run();
    const stray = join(box.home, 'node_modules/sqlite3');
    const onPath = join(dirname(box.home), 'elsewhere/sqlite3');
    for (const dir of [stray, onPath]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'package.json'), '{"name":"sqlite3","version":"6.0.1"}');
      writeFileSync(join(dir, 'index.js'), '');
    }
    const bad = release('1.2.0', { name: 'no-module', noModule: true });
    const result = await box.run({ base: bad, env: { NODE_PATH: dirname(onPath) } });
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/^error: .*sqlite3/im);
    expect(box.version()).toBe('Argos v1.0.0');
    expect(readdirSync(box.share)).toEqual(['argos7']);
  });

  it('puts the old version back when the new one cannot be moved in', async () => {
    const box = sandbox();
    await box.run();
    executable(join(box.stubs, 'mv'), [
      'case "$1" in */stage) exit 1 ;; esac',
      'PATH=${PATH#*:} exec mv "$@"',
    ]);
    const result = await box.run({ base: second });
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/^error: /m);
    expect(box.version()).toBe('Argos v1.0.0');
    expect(readdirSync(box.share)).toEqual(['argos7']);
  });

  it('cleans up when it is stopped halfway', async () => {
    const box = sandbox();
    await box.run();
    executable(join(box.stubs, 'npm'), [
      '[ "$1" != --version ] || { echo 11.0.0; exit 0; }',
      'touch "$HOME/npm-started"',
      'sleep 20',
    ]);
    const result = await box.run({
      base: second,
      started: (pid) => {
        const timer = setInterval(() => {
          if (!existsSync(join(box.home, 'npm-started'))) return;
          clearInterval(timer);
          process.kill(-pid, 'SIGTERM');
        }, 20);
        timer.unref();
      },
    });
    expect(result.code).toBe(143);
    expect(box.version()).toBe('Argos v1.0.0');
    expect(readdirSync(box.share)).toEqual(['argos7']);
  });

  it('refuses to replace a foreign argos command', async () => {
    const box = sandbox();
    mkdirSync(dirname(box.link), { recursive: true });
    writeFileSync(box.link, 'mine');
    const file = await box.run();
    expect(file.code).toBe(1);
    expect(file.err).toContain(box.link);
    expect(readFileSync(box.link, 'utf8')).toBe('mine');

    rmSync(box.link);
    symlinkSync('/opt/argos/bin/argos', box.link);
    expect((await box.run()).code).toBe(1);
    expect(readlinkSync(box.link)).toBe('/opt/argos/bin/argos');
    expect(existsSync(box.share)).toBe(false);
  });

  it('refuses an install directory with other files', async () => {
    const box = sandbox();
    const dir = join(box.share, 'argos7');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.notes'), 'mine');
    const result = await box.run();
    expect(result.code).toBe(1);
    expect(result.err).toContain('.notes');
    expect(readdirSync(dir)).toEqual(['.notes']);
    expect(existsSync(box.link)).toBe(false);
  });

  it.each([
    ['only service.lock', { 'service.lock': '' }],
    ['only .argos-encrypting', { '.argos-encrypting': '' }],
    ['an empty database', { 'argos.db': '' }],
  ])('treats an interrupted setup as incomplete: %s', async (_, files) => {
    const box = sandbox();
    mkdirSync(box.storage);
    for (const [name, data] of Object.entries(files)) writeFileSync(join(box.storage, name), data);
    const result = await box.run();
    expect(result.code).toBe(0);
    expect(box.calls()).not.toMatch(/mcp add|install-plugin|setup/);
    expect(result.out).toContain(recovery);
  });

  it('tells you to continue setup when only a pending passphrase is left', async () => {
    const box = sandbox();
    mkdirSync(box.storage);
    writeFileSync(join(box.storage, 'argos.db'), 'data');
    writeFileSync(join(box.storage, 'storage.kdf'), 'pending');
    const result = await box.run();
    expect(result.code).toBe(0);
    expect(box.calls()).not.toMatch(/mcp add|install-plugin|setup/);
    expect(result.out).toContain(`not finished. To continue, run:\n  ${box.link} setup\n`);
    expect(result.out).not.toContain(recovery);
  });

  it('rejects an old Node.js', async () => {
    const box = sandbox();
    executable(join(box.stubs, 'node'), ['echo v22.0.0']);
    executable(join(box.stubs, 'npm'), ['echo 9.8.0']);
    const result = await box.run();
    expect(result.code).toBe(1);
    expect(result.err).toContain('24.15');
    expect(result.err).toContain('npm 10');
    expect(readdirSync(box.home)).toEqual([]);
  });

  it.each([['--wat'], ['--version=1.2'], ['--version=1.0.0/../x'], ['--version=2.0.0']])(
    'refuses %s',
    async (arg) => {
      const box = sandbox();
      const result = await box.run({ args: [arg] });
      expect(result.code).toBe(1);
      expect(result.err).toMatch(/^error: /);
      expect(existsSync(box.link)).toBe(false);
    }
  );

  it('installs the version you ask for', async () => {
    const box = sandbox();
    expect((await box.run({ args: ['--version=v1.0.0', '--no-claude'] })).code).toBe(0);
    expect(box.version()).toBe('Argos v1.0.0');
  });

  it('works with a space in HOME', async () => {
    const box = sandbox('my home');
    box.ready();
    const result = await box.run();
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(box.calls()).toContain(`-- ${box.bin} serve`);
    expect((await box.run({ base: second })).code).toBe(0);
    expect(box.version()).toBe('Argos v1.1.0');
  });

  it('accepts a HOME that ends in a slash', async () => {
    const box = sandbox();
    expect((await box.run()).code).toBe(0);
    const result = await box.run({ base: second, env: { HOME: `${box.home}//` } });
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(readlinkSync(box.link)).toBe(box.bin);
    expect(box.version()).toBe('Argos v1.1.0');
  });

  it('works from a directory that is gone', async () => {
    const box = sandbox();
    const command: [string, ...string[]] = [
      shell,
      '-c',
      `mkdir gone && cd gone && rmdir ../gone && exec ${shell} '${installer}'`,
    ];
    expect((await box.run({ command })).code).toBe(0);
    expect(box.version()).toBe('Argos v1.0.0');
  });

  it('warns when another argos comes first on PATH', async () => {
    const box = sandbox();
    const other = join(box.stubs, 'argos');
    executable(other, ['echo other']);
    const PATH = `${box.stubs}:${systemPath}:${dirname(box.link)}/`;
    const result = await box.run({ env: { PATH } });
    expect(result.code).toBe(0);
    expect(result.err).toMatch(/^warning: .*another argos/im);
    expect(result.err).toContain(other);
    rmSync(other);
    expect(await box.run({ env: { PATH } })).toMatchObject({ code: 0, err: '' });
  });

  it('accepts binary checksum lines and a .DS_Store file', async () => {
    const box = sandbox();
    await box.run();
    writeFileSync(join(box.share, 'argos7/.DS_Store'), '');
    const base = release('1.3.0');
    const sums = join(base, 'SHA256SUMS');
    writeFileSync(sums, readFileSync(sums, 'utf8').replace(/ {2}/g, ' *'));
    expect(await box.run({ base })).toMatchObject({ code: 0, err: '' });
    expect(box.version()).toBe('Argos v1.3.0');
  });

  it('runs nothing when the download is cut off', async () => {
    const box = sandbox();
    const script = readFileSync(installer, 'utf8');
    const end = script.trimEnd().length;
    for (const length of [end >> 2, end >> 1, Math.floor(end * 0.9), end - 1]) {
      const result = await box.run({ command: [shell, '-s'], input: script.slice(0, length) });
      expect(result.out).toBe('');
      expect(readdirSync(box.home)).toEqual([]);
    }
  });

  const pty =
    process.platform === 'linux' && spawnSync('script', ['--version']).status === 0 ? it : it.skip;

  pty('runs setup on the terminal first', async () => {
    const box = sandbox();
    const command: [string, ...string[]] = [
      'script',
      '-qec',
      `cat '${installer}' | ${shell}`,
      '/dev/null',
    ];
    const result = await box.run({ command });
    expect(result.code).toBe(0);
    const calls = box.calls();
    expect(calls).toContain('argos setup --encrypt\n');
    expect(calls.indexOf('claude mcp add')).toBeGreaterThan(calls.indexOf('setup --encrypt'));
    expect(lstatSync(box.link).isSymbolicLink()).toBe(true);
  });

  pty('leaves Claude Code alone when setup stops early', async () => {
    const box = sandbox();
    const command: [string, ...string[]] = [
      'script',
      '-qec',
      `cat '${installer}' | ${shell}`,
      '/dev/null',
    ];
    const result = await box.run({ command, env: { FAKE_SETUP_STOPS: '1' } });
    expect(result.code).toBe(0);
    expect(box.calls()).toContain('setup --encrypt');
    expect(box.calls()).not.toMatch(/mcp add|install-plugin/);
    // Only `pending` is told to continue with setup. Other unfinished states get the guide.
    expect(result.out).toMatch(/To continue, run:\s+\S+\/argos setup\s/);
    expect(result.out).not.toContain(recovery);
  });

  pty('does not open setup with --no-setup', async () => {
    const box = sandbox();
    const command: [string, ...string[]] = [
      'script',
      '-qec',
      `cat '${installer}' | ${shell} -s -- --no-setup`,
      '/dev/null',
    ];
    const result = await box.run({ command });
    expect(result.code).toBe(0);
    expect(box.calls()).not.toContain('setup');
    expect(existsSync(box.storage)).toBe(false);
    expect(result.out).toContain('argos setup --encrypt');
  });
});
