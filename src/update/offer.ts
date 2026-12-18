import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { defaultHome } from '../cli/commands.js';
import { marketplacePath } from '../cli/install-plugin.js';
import { checkPrivateHome, dial, endpoint } from '../service/endpoint.js';
import { handshake } from '../service/protocol.js';
import { request, type Operations } from '../service/router.js';
import { accent, bad, good, heading, muted } from '../terminal/theme.js';
import { SERVER_VERSION } from '../types/index.js';
import { notNow, offeredUpdate, skip } from './check.js';
import { installerOf } from './release.js';

export const UPDATE_GUIDE = 'https://argos.aranea.dev/install.html#update';

/** Only the installer's own copy, with its default home, can be replaced by the installer. */
export function installedByScript(
  home: string,
  cli = fileURLToPath(new URL('../cli.js', import.meta.url))
): boolean {
  if (process.platform === 'win32' || home !== defaultHome()) return false;
  try {
    const own = realpathSync(join(homedir(), '.local/share/argos7/node_modules')) + sep;
    return realpathSync(cli).startsWith(own);
  } catch {
    return false;
  }
}

type Input = Pick<
  NodeJS.ReadStream,
  'setRawMode' | 'isRaw' | 'on' | 'off' | 'resume' | 'pause' | 'setEncoding'
>;
interface IO {
  input: Input;
  output: { write(text: string): unknown };
}

/** One of `keys`. Several characters at once are a paste and choose nothing. */
async function choose(io: IO, keys: string): Promise<string> {
  const raw = io.input.isRaw;
  io.input.setRawMode(true);
  io.input.setEncoding('utf8');
  io.input.resume();
  try {
    return await new Promise((done) => {
      const listen = (data: string | Buffer) => {
        const text = String(data);
        const key = text === '\x1b' ? 'n' : text.toLowerCase();
        if (key !== '\x03' && (key.length !== 1 || !keys.includes(key))) return;
        io.input.off('data', listen);
        done(key);
      };
      io.input.on('data', listen);
    });
  } finally {
    io.input.setRawMode(raw);
    io.input.pause();
  }
}

/** Ask a running service. Undefined when there is none, or one too old to know the question. */
async function ask<K extends 'service.busy' | 'service.stop' | 'status'>(
  home: string,
  op: K
): Promise<Operations[K]['result'] | undefined> {
  try {
    const socket = await dial(endpoint(checkPrivateHome(home)));
    if (!socket) return undefined;
    const client = await handshake(socket);
    try {
      return await request(client, op, null, AbortSignal.timeout(5000));
    } finally {
      client.close();
    }
  } catch {
    return undefined;
  }
}

function run(
  command: string,
  args: string[],
  stdio: 'inherit' | ['ignore', 'inherit', 'inherit'],
  env: Record<string, string> = {}
) {
  return new Promise<number>((done) => {
    const child = spawn(command, args, { stdio, env: { ...process.env, ...env } });
    child.once('error', () => done(1));
    child.once('close', (code) => done(code ?? 1));
  });
}

/** Run the release's own installer. It checks the package and keeps this version when it fails. */
async function install(version: string): Promise<boolean> {
  const directory = mkdtempSync(join(tmpdir(), 'argos-update-'));
  try {
    const script = join(directory, 'install.sh');
    writeFileSync(script, await installerOf(version), { mode: 0o600 });
    // Without the pane this copy was installed with --no-claude. Keep it that way.
    const claude = installedPane() ? [] : ['--no-claude'];
    const code = await run(
      'sh',
      [script, `--version=${version}`, ...claude],
      ['ignore', 'inherit', 'inherit'],
      { ARGOS_UPDATING: '1' }
    );
    return code === 0;
  } catch {
    return false;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function installedPane() {
  try {
    return !!realpathSync(marketplacePath());
  } catch {
    return false;
  }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Stop the service of the old version once nothing runs on it any more, and wait until it is gone. */
async function stopOld(home: string, io: IO, patience: number): Promise<boolean> {
  const deadline = Date.now() + patience;
  const pid = (await ask(home, 'status'))?.pid;
  if (pid === undefined) return true;
  let stopped = await ask(home, 'service.stop');
  if (stopped === false) io.output.write('Waiting for a running query to finish...\n');
  while (stopped === false && Date.now() < deadline) {
    await delay(500);
    stopped = await ask(home, 'service.stop');
  }
  if (stopped === false) return false;
  for (let i = 0; alive(pid) && i < 200; i++) await delay(50);
  return !alive(pid);
}

/**
 * Offer a newer version before the terminal opens. Resolves to an exit code when the new
 * version took over or the person left, and to undefined to go on with this one.
 */
export async function offerUpdate(
  home: string,
  args: string[],
  io: IO = { input: process.stdin, output: process.stdout },
  { patience = 180000, installable = installedByScript(home) } = {}
): Promise<number | undefined> {
  const version = await offeredUpdate(home);
  if (!version) return undefined;
  const say = (text = '') => io.output.write(text + '\n');
  const key = (name: string, label: string) => `  ${accent(name)}  ${label}`;
  say();
  say(`${heading('argos')}  Argos ${version} is available. You have ${SERVER_VERSION}.`);
  say();
  if (installable) {
    say('Updating restarts the Argos service. Claude Code loses its connection to Argos until');
    say('you restart it, and encrypted storage has to be unlocked again.');
    say();
    say(`${key('y', 'Update now')}  ${key('n', 'Not now')}  ${key('s', 'Skip this version')}`);
  } else {
    say(`See ${UPDATE_GUIDE} for how to update this installation.`);
    say();
    say(`${key('n', 'Continue')}  ${key('s', 'Skip this version')}`);
  }
  say(muted('  Run argos updates off to stop checking.'));
  say();
  const answer = await choose(io, installable ? 'yns' : 'ns');
  if (answer === '\x03') return 130;
  if (answer === 's') skip(home, version);
  if (answer === 'n') notNow(home);
  if (answer !== 'y') return undefined;

  const proceed = async (text: string) => {
    say(text);
    say('Press Enter to open Argos.');
    return (await choose(io, '\r\n')) === '\x03' ? 130 : undefined;
  };
  if (await ask(home, 'service.busy'))
    return proceed('A query is running or waits for approval. Update when it is done.');
  if (!(await install(version)))
    return proceed(bad(`Argos ${version} was not installed. You still have ${SERVER_VERSION}.`));
  if (!(await stopOld(home, io, patience))) {
    say(`Argos ${version} is installed, but the old service still runs.`);
    say('It stops a minute after its last client closes. Close Claude Code, then run argos.');
    return 0;
  }
  say(good(`Opening Argos ${version}...`));
  return run(process.execPath, [process.argv[1], ...args], 'inherit');
}
