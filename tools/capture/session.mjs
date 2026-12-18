/**
 * Dev-only. Runs Claude Code in an isolated tmux session for the recording: its
 * own CLAUDE_CONFIG_DIR and HOME, so none of your settings, plugins or MCP
 * servers load, and a data dir that marks every process it starts.
 */
import { randomBytes } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmuxArgv, tmux } from './driver.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanups = [];

/** Adds a step for runCleanups; the function it returns takes the step back out, for work that cleaned up after itself. */
export function registerCleanup(fn) {
  cleanups.push(fn);
  return () => {
    const at = cleanups.lastIndexOf(fn);
    if (at !== -1) cleanups.splice(at, 1);
  };
}

/** Runs every registered step once, last registered first; a step that throws does not stop the rest. */
export async function runCleanups() {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    try {
      await fn();
    } catch (error) {
      process.stderr.write(`cleanup: ${error.message}\n`);
    }
  }
}

/**
 * One way out for the whole process: the first handler to fire runs the
 * cleanups and then exits with its own code; every later one, of any kind (a
 * repeated Ctrl-C, a SIGTERM during a SIGINT's cleanup, an error thrown from a
 * cleanup step), joins that same run instead of exiting while it is still
 * stopping the session or removing its files.
 */
export function exitGroup({
  exit = (c) => process.exit(c),
  log = (m) => process.stderr.write(m),
} = {}) {
  let leaving = null;
  return (code) => (reason) => {
    if (reason instanceof Error) log(`${reason.stack ?? reason.message}\n`);
    leaving ??= runCleanups().then(() => exit(code));
    return leaving;
  };
}

const leave = exitGroup();
let installed = false;

/** Makes sure a signal, an uncaught exception or an unhandled rejection still leaves nothing behind. */
export function installExitHandlers() {
  if (installed) return;
  installed = true;
  process.on('SIGINT', leave(130));
  process.on('SIGTERM', leave(143));
  process.on('uncaughtException', leave(1));
  process.on('unhandledRejection', leave(1));
}

/**
 * The PIDs of processes (the argos MCP server, the CLI the pane runs)
 * started against this data copy, known by the exact ARGOS_CAPTURE_DATA in
 * their own environment. Their command lines name only a config path, and a
 * user's own argos could share the CLI path, so they are never matched on that.
 */
export async function ownProcesses(dataCopy, { procRoot = '/proc', self = process.pid } = {}) {
  const mark = `ARGOS_CAPTURE_DATA=${dataCopy}`;
  const pids = [];
  for (const entry of await readdir(procRoot).catch(() => [])) {
    if (!/^\d+$/.test(entry)) continue;
    const pid = Number(entry);
    if (pid <= 1 || pid === self) continue;
    const environ = await readFile(path.join(procRoot, entry, 'environ'), 'utf8').catch(() => '');
    if (environ.split('\0').includes(mark)) pids.push(pid);
  }
  return pids;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const signal = (pid, name) => {
  try {
    process.kill(pid, name);
  } catch {
    // Gone already.
  }
};

/** SIGTERM to every process started against the copy, then SIGKILL to any of them still there after `graceMs`. */
export async function stopProcesses(dataCopy, graceMs = 3000) {
  const pids = await ownProcesses(dataCopy);
  for (const pid of pids) signal(pid, 'SIGTERM');
  const end = Date.now() + graceMs;
  while (pids.some(alive) && Date.now() < end) await sleep(100);
  // Matched again, so a PID reused in the meantime is never hit.
  const left = new Set(await ownProcesses(dataCopy));
  for (const pid of pids.filter((p) => left.has(p))) signal(pid, 'SIGKILL');
}

/** A tmux session name no leftover session can share: this PID plus a random suffix. */
export const sessionName = (pid = process.pid) =>
  `argos-capture-${pid}-${randomBytes(4).toString('hex')}`;

/**
 * The command that starts the session on its own tmux server (`-L`, so the
 * user's server and its options are never touched): focus events on there,
 * or Claude Code prints a tmux hint at the bottom of the first frames. Only
 * the MCP servers in `mcpFile` load (`--strict-mcp-config`).
 */
export function launchArgv(session, { env, project, pluginDir, mcpFile, claudeArgs }) {
  const envArgs = SESSION_ENV.flatMap((k) => ['-e', `${k}=${env[k]}`]);
  return tmuxArgv(session, [
    'start-server',
    ';',
    'set-option',
    '-s',
    'focus-events',
    'on',
    ';',
    'new-session',
    '-d',
    '-s',
    session.name,
    '-x',
    String(session.cols),
    '-y',
    String(session.rows),
    ...envArgs,
    '-c',
    project,
    'claude',
    '--plugin-dir',
    pluginDir,
    '--strict-mcp-config',
    '--mcp-config',
    mcpFile,
    ...claudeArgs,
  ]);
}

/** Where tmux keeps a server's socket: its own dir per user, under TMUX_TMPDIR or /tmp. */
export const socketPath = (socket) =>
  path.join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${process.getuid()}`, socket);

/** Ends the session's whole tmux server and removes its socket, then whatever is left on its data copy. */
export async function stopSession(session) {
  // Tolerates a server that never started or is gone already.
  await tmux(session, ['kill-server']).catch(() => {});
  // A killed server leaves its socket file behind.
  await rm(session.socketPath ?? socketPath(session.socket), {
    force: true,
  });
  // The MCP server leaves with the session as a rule; what is left is stopped by its data copy.
  await stopProcesses(session.dataCopy);
}

const SESSION_ENV = [
  'CLAUDE_CONFIG_DIR',
  'ARGOS_CAPTURE_DATA',
  'COLORTERM',
  'CLAUDE_CODE_TMUX_TRUECOLOR',
  'ENABLE_CLAUDEAI_MCP_SERVERS',
  'DISABLE_AUTOUPDATER',
  'IS_DEMO',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'HOME',
];

/** The environment a session runs with: the capture's own dirs, never the user's. */
export function sessionEnv({ configDir, dataCopy, home, base = process.env }) {
  return {
    ...base,
    CLAUDE_CONFIG_DIR: configDir,
    ARGOS_CAPTURE_DATA: dataCopy,
    COLORTERM: 'truecolor',
    // Inside tmux Claude Code drops to 256 colours unless told the multiplexer passes truecolor on.
    CLAUDE_CODE_TMUX_TRUECOLOR: '1',
    // The account's claude.ai connectors are not the capture's business, and an update must not run mid-capture.
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    DISABLE_AUTOUPDATER: '1',
    // Claude Code's demo mode: no account email or organisation on screen.
    IS_DEMO: '1',
    // Essential traffic only, which also keeps promotional notices out of the startup header.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // HOME is a temp dir, never the user's: Claude Code names the project
    // `~/<name>` in its header when the project lies in HOME (so the shot
    // reads ~/argos-demo, not a temp path), and with the user's HOME it
    // would also find their ~/.claude.json, rules and memory.
    HOME: home,
  };
}
