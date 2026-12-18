import { spawn } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  exitGroup,
  ownProcesses,
  registerCleanup,
  runCleanups,
  sessionEnv,
  sessionName,
  stopProcesses,
} from './session.mjs';

describe('cleanup', () => {
  it('runs every registered step once, last first, even when one throws', async () => {
    const seen = [];
    registerCleanup(() => seen.push('a'));
    registerCleanup(() => {
      seen.push('b');
      throw new Error('x');
    });
    // The failed step is reported, and the report is this test's to check.
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    let written;
    try {
      await runCleanups();
      await runCleanups();
      written = stderr.mock.calls.map(([chunk]) => String(chunk));
    } finally {
      stderr.mockRestore();
    }
    expect(seen).toEqual(['b', 'a']);
    expect(written).toEqual(['cleanup: x\n']);
  });
});

describe('exitGroup', () => {
  it('cleans up once, exits with its code, and folds a repeat into the same run', async () => {
    const seen = [];
    const exits = [];
    registerCleanup(async () => {
      await new Promise((r) => setTimeout(r, 10));
      seen.push('stop');
    });
    const leave = exitGroup({ exit: (c) => exits.push(c), log: () => {} });
    const handler = leave(143);
    const first = handler();
    expect(handler()).toBe(first);
    await first;
    expect(seen).toEqual(['stop']);
    expect(exits).toEqual([143]);
  });
  it('exits once, after the first cleanup ends, with the first code, when other handlers fire meanwhile', async () => {
    const events = [];
    let release;
    registerCleanup(() => new Promise((r) => (release = r)).then(() => events.push('cleaned')));
    const leave = exitGroup({
      exit: (c) => events.push(`exit ${c}`),
      log: () => {},
    });
    const sigint = leave(130)();
    await new Promise((r) => setTimeout(r, 5));
    const sigterm = leave(143)();
    const rejection = leave(1)(new Error('late'));
    await new Promise((r) => setTimeout(r, 5));
    expect(events).toEqual([]);
    release();
    await Promise.all([sigint, sigterm, rejection]);
    expect(events).toEqual(['cleaned', 'exit 130']);
  });
});

describe('sessionName', () => {
  it('carries the pid and a random suffix', () => {
    const a = sessionName(42);
    expect(a).toMatch(/^argos-capture-42-[0-9a-f]{8}$/);
    expect(sessionName(42)).not.toBe(a);
  });
});

describe('ownProcesses', () => {
  it('matches only the exact data copy in a process environment', async () => {
    const proc = await mkdtemp(path.join(os.tmpdir(), 'proc-'));
    const copy = '/tmp/argos-capture-abc/data';
    const procs = {
      100: [`ARGOS_CAPTURE_DATA=${copy}`, 'PATH=/usr/bin'],
      101: [`ARGOS_CAPTURE_DATA=${copy}-other`],
      102: [`ARGOS_CAPTURE_DATA=${copy}/nested`],
      103: ['ARGOS_CAPTURE_DATA=/root/argos-demo'],
      104: [`NOTE=ARGOS_CAPTURE_DATA=${copy}`],
      105: [`ARGOS_CAPTURE_DATA=${copy}`],
      self: [`ARGOS_CAPTURE_DATA=${copy}`],
    };
    try {
      for (const [entry, vars] of Object.entries(procs)) {
        await mkdir(path.join(proc, entry));
        await writeFile(path.join(proc, entry, 'environ'), vars.join('\0') + '\0');
      }
      await mkdir(path.join(proc, '106'));
      expect((await ownProcesses(copy, { procRoot: proc, self: 105 })).sort()).toEqual([100]);
      expect(
        await ownProcesses('/root/argos-demo', {
          procRoot: proc,
          self: 1,
        })
      ).toEqual([103]);
    } finally {
      await rm(proc, { recursive: true, force: true });
    }
  });
});

describe('stopProcesses', () => {
  it('ends a process that ignores SIGTERM with SIGKILL, and leaves a process on another data dir alone', async () => {
    const copy = `/tmp/argos-capture-spec-${process.pid}/data`;
    const stubborn = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
    const start = (dir) => {
      const child = spawn(process.execPath, ['-e', stubborn], {
        env: { ...process.env, ARGOS_CAPTURE_DATA: dir },
        stdio: 'ignore',
      });
      const ended = new Promise((resolve) => child.once('exit', (code, signal) => resolve(signal)));
      return { child, ended };
    };
    const ours = start(copy);
    const theirs = start(`${copy}-user`);
    try {
      await new Promise((r) => setTimeout(r, 300));
      await stopProcesses(copy, 500);
      await expect(ours.ended).resolves.toBe('SIGKILL');
      expect(theirs.child.exitCode).toBeNull();
      expect(theirs.child.signalCode).toBeNull();
    } finally {
      ours.child.kill('SIGKILL');
      theirs.child.kill('SIGKILL');
    }
  });
});

describe('sessionEnv', () => {
  it("points Claude Code, the argos processes and HOME at the capture's own dirs", () => {
    const env = sessionEnv({
      configDir: '/tmp/argos-capture-x/.claude-capture',
      dataCopy: '/tmp/argos-capture-x/argos-demo',
      home: '/tmp/argos-capture-x',
      base: { PATH: '/usr/bin', HOME: '/home/me', CLAUDE_CONFIG_DIR: '/home/me/.claude' },
    });
    expect(env).toMatchObject({
      PATH: '/usr/bin',
      HOME: '/tmp/argos-capture-x',
      CLAUDE_CONFIG_DIR: '/tmp/argos-capture-x/.claude-capture',
      ARGOS_CAPTURE_DATA: '/tmp/argos-capture-x/argos-demo',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      DISABLE_AUTOUPDATER: '1',
      IS_DEMO: '1',
    });
  });
});
