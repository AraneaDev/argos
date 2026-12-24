import { execFile } from 'node:child_process';
import crypto, { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters, promisify } from 'node:util';
import { doctor } from '../../../src/cli/doctor.js';
import { dial, endpoint } from '../../../src/service/endpoint.js';
import { handshake, type LocalClient } from '../../../src/service/protocol.js';
import { reserveEncryption, storageMode } from '../../../src/storage/bootstrap.js';
import { newConnection } from '../../../src/management/connections.js';
import { openStores } from '../../../src/storage/stores.js';
import { runManagedTerminal } from '../../../src/terminal/run.js';
import type { Menu } from '../../../src/ui/menu.js';
import { interactive } from '../../../src/ui/security.js';

const secret = randomUUID();
let env: NodeJS.ProcessEnv;
let root: string;
let home: string;
const clients = new Set<LocalClient>();
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'argos-keys-'));
  home = join(root, 'home');
  env = {
    ...process.env,
    NODE_OPTIONS: '--import=' + pathToFileURL(resolve('tests/fixtures/ts-loader.mjs')).href,
    ARGOS_SERVICE_IDLE_MS: '400',
    HOME: root,
  };
});
async function stop() {
  for (const c of clients) c.close();
  clients.clear();
  await delay(650);
}
afterEach(async () => {
  await stop();
  rmSync(root, { recursive: true, force: true });
});
async function start(path = home) {
  // Boot via the same isolated Node environment and IPC as an independent CLI.
  const cli = promisify(execFile)(
    process.execPath,
    [resolve('src/cli.ts'), 'pane-helper', 'changes', path],
    { env, cwd: root }
  );
  const result = await cli.catch((error: Error & { stdout: string; stderr: string }) => error);
  expect(result.stdout + result.stderr).not.toContain(secret);
  const socket = await dial(endpoint(path));
  if (!socket) throw Error('Missing local service');
  const client = await handshake(socket);
  clients.add(client);
  if ((await client.request('storage.status', null)) !== 'plain') expect(result.stdout).toBe('');
  return client;
}
function terminal(c: LocalClient, pane = false, columns = 90) {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns, rows: 24 });
  let all = '';
  output.on('data', (data) => (all += data.toString()));
  const running = runManagedTerminal(
    c,
    { input, output },
    pane ? { target: 'home' } : undefined
  ).catch((error) => error);
  async function press(keys: string, match: string) {
    input.write(keys);
    // Up to 10 s: a passphrase step runs the key derivation, which is slow by design
    // and slower still while the whole suite shares the machine.
    for (let i = 0; i < 1000; i++) {
      if (stripVTControlCharacters(all.split('\x1b[2J').pop()!).includes(match)) return;
      await delay(10);
    }
    throw Error('Missing ' + match);
  }
  return { input, running, press, output, frames: () => all };
}
function scan(dir: string, ...canaries: string[]) {
  for (const file of readdirSync(dir)) {
    const path = join(dir, file);
    if (!statSync(path).isFile()) continue;
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o077).toBe(0);
    for (const text of canaries) expect(readFileSync(path).includes(text)).toBe(false);
  }
}
test('TTY-only fresh setup, independent locks, cold pane unlock, no downgrade or competing owner', async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [resolve('src/cli.ts'), 'tui', '--managed-home', home, '--encrypt'],
    { env }
  );
  expect(stdout).toContain('USAGE');
  expect(existsSync(home)).toBe(false);
  await reserveEncryption(home);
  const c = await start();
  expect(await c.request('storage.status', null)).toBe('setup');
  await expect(c.request('changes', null)).rejects.toThrow('locked');
  const tui = terminal(c);
  try {
    await tui.press('', 'Create encrypted');
    await tui.press('\r', 'record counts');
    await tui.press('y', 'New storage passphrase');
    await tui.press(secret + '\r', 'Repeat');
    await tui.press('mismatch\r', 'do not match');
    expect(existsSync(join(home, 'argos.db'))).toBe(false);
    await tui.press('\r', 'confirm');
    await tui.press('y', 'New storage passphrase');
    await tui.press(secret + '\r', 'Repeat');
    await tui.press(secret + '\r', 'm: manage');
    expect(tui.frames()).not.toContain(secret);
    const { pid } = (await c.request('status', null)) as { pid: number };
    if (process.platform === 'linux')
      for (const file of ['cmdline', 'environ'])
        expect(readFileSync('/proc/' + pid + '/' + file).includes(secret)).toBe(false);
  } finally {
    tui.input.write('\x03');
    await tui.running;
  }
  await interactive(c, 'setup', { mode: 'protected', idleMs: 60000 }, async () => ({
    newPassword: randomUUID(),
  }));
  await interactive(c, 'vault-create', null, async () => ({ vaultPassword: randomUUID() }));
  await stop();
  const next = await start();
  const other = await start();
  expect(next.serviceId).not.toBe(c.serviceId);
  expect(next.serviceId).toBe(other.serviceId);
  expect(await next.request('storage.status', null)).toBe('locked');
  for (const [op, input] of [
    ['changes', null],
    ['management.status', null],
    ['storage.prepare', 'storage-setup'],
    ['tool', {}],
    ['doctor', null],
  ] as const)
    await expect(other.request(op, input)).rejects.toThrow();
  const challenge = (await next.request('storage.prepare', 'storage-unlock')) as { id: string };
  const answer = { id: challenge.id, confirmed: true, storagePassword: secret };
  await expect(other.request('storage.confirm', answer)).rejects.toThrow();
  await expect(
    next.request('storage.confirm', { ...answer, storagePassword: '' })
  ).rejects.toThrow();
  await expect(next.request('storage.confirm', answer)).rejects.toThrow();
  const pane = terminal(next, true, 314);
  const checkLeftEdge = () => {
    const frame = stripVTControlCharacters(pane.frames().split('\x1b[2J').pop()!);
    expect(frame.search(/\S/)).toBe(2);
  };
  try {
    await pane.press('', 'Unlock storage');
    checkLeftEdge();
    await pane.press('\r', 'confirm');
    checkLeftEdge();
    await pane.press('y', 'Storage passphrase');
    checkLeftEdge();
    await pane.press('wrong\r', 'try again');
    checkLeftEdge();
    expect(await other.request('storage.status', null)).toBe('locked');
    await pane.press('\r', 'confirm');
    checkLeftEdge();
    await pane.press('y', 'Storage passphrase');
    checkLeftEdge();
    await pane.press(secret + '\r', 'Management locked');
    checkLeftEdge();
    expect(pane.frames()).not.toContain(secret);
    expect(await other.request('management.status', null)).toMatchObject({
      mode: 'protected',
      authenticated: false,
      vaultConfigured: true,
      vaultUnlocked: false,
    });
  } finally {
    pane.input.write('\x03');
    await pane.running;
  }
  scan(home, secret);
}, 20000);

test('reviewed plaintext conversion publishes an independent encrypted backup with a new passphrase', async () => {
  const source = await openStores(home);
  const canary = randomUUID();
  source.config.set('connection:abc', {
    ...newConnection('sqlite'),
    id: 'abc',
    name: canary,
    revision: 1,
    enabled: true,
  });
  source.cache.set('k', canary);
  source.activity.set('k', canary);
  source.close();
  await expect(reserveEncryption(home)).rejects.toThrow();
  const c = await start();
  await interactive(c, 'setup', { mode: 'standard', idleMs: 60000 }, async () => ({}));
  const read = async (operation: string, input: unknown) =>
    (await c.request('management.read', { operation, input })) as Menu;
  const destination = join(root, 'converted');
  const prepare = async (path: string) => {
    const main = await read('menu', 'home');
    const key = main.items.find((i) => i.label.startsWith('Encrypted backup'))!.key;
    const review = await read('choose', { key, value: path });
    return { key: review.items.find((i) => i.confirm)!.key };
  };
  await expect(prepare(home)).rejects.toThrow();
  await expect(prepare('relative')).rejects.toThrow();
  await expect(prepare(join(home, 'argos.db-journal'))).rejects.toThrow();
  const raced = join(root, 'raced');
  const proposal = await prepare(raced);
  writeFileSync(raced, 'unrelated');
  await expect(
    interactive(c, 'apply', proposal, async () => ({ storagePassword: secret }))
  ).rejects.toThrow();
  expect(readFileSync(raced, 'utf8')).toBe('unrelated');
  const target = await prepare(destination);
  await expect(interactive(c, 'apply', target, async () => null)).rejects.toThrow();
  expect(existsSync(destination)).toBe(false);
  await interactive(c, 'apply', target, async (challenge) => {
    expect(challenge.fields).toEqual(['storagePassword']);
    expect(JSON.stringify(challenge.review)).toContain('remains plaintext');
    return { storagePassword: secret };
  });
  expect(readFileSync(join(home, 'argos.db')).includes(canary)).toBe(true);
  scan(destination, secret, canary);
  const backup = await start(destination);
  await interactive(backup, 'storage-unlock', null, async () => ({ storagePassword: secret }));
  expect(await backup.request('changes', null)).toMatchObject({ connections: [{ name: canary }] });
  expect(await c.request('storage.status', null)).toBe('plain');
  await stop();
  const { derive } = await import('../../../src/policy/password.js');
  const key = await derive(
    'storage',
    secret,
    readFileSync(join(destination, 'storage.kdf'), 'utf8').slice(3)
  );
  const restored = await openStores(destination, key);
  expect(restored.cache.get('k')).toBe(canary);
  expect(restored.activity.get('k')).toBe(canary);
  expect(restored.config.entries('audit:').map(([, event]) => event)).toContainEqual(
    expect.objectContaining({ action: 'storage-unlock', decision: 'authorized' })
  );
  expect(JSON.stringify(restored.config.entries())).not.toContain(secret);
  restored.close();
  key.fill(0);
}, 20000);

test('a disconnect while entering storage credentials holds the raw terminal through pasted returns', async () => {
  await reserveEncryption(home);
  const client = await start();
  const tui = terminal(client);
  try {
    await tui.press('', 'Create encrypted');
    await tui.press('\r', 'confirm');
    await tui.press('y', 'New storage passphrase');
    client.close();
    await tui.press('', 'disconnected');
    tui.input.write(secret + '\x1b[200~\rq\x1b[201~');
    tui.output.emit('resize');
    expect(tui.frames()).not.toContain(secret);
    expect(tui.input.setRawMode.mock.calls).toEqual([[true]]);
    tui.input.write('\r');
    expect(await tui.running).toEqual(Error('Local service disconnected'));
    expect(existsSync(join(home, 'argos.db'))).toBe(false);
  } finally {
    tui.input.write('\x03');
    await tui.running;
  }
});

test('missing metadata, unsupported crypto and missing databases cannot initialize over protected files', async () => {
  await reserveEncryption(home);
  const c = await start();
  await interactive(c, 'storage-setup', null, async () => ({ storagePassword: secret }));
  await stop();
  const fault = jest.spyOn(crypto, 'getCiphers').mockReturnValue([]);
  try {
    expect(storageMode(home)).toBe('recovery');
  } finally {
    fault.mockRestore();
  }
  const file = join(home, 'storage.kdf');
  const metadata = readFileSync(file);
  unlinkSync(file);
  const before = readFileSync(join(home, 'argos.db'));
  const lost = await start();
  expect(await lost.request('storage.status', null)).toBe('recovery');
  await expect(lost.request('changes', null)).rejects.toThrow('locked');
  await expect(lost.request('storage.prepare', 'storage-setup')).rejects.toThrow();
  await expect(reserveEncryption(home)).rejects.toThrow();
  expect(readFileSync(join(home, 'argos.db')).equals(before)).toBe(true);
  await stop();
  writeFileSync(file, metadata, { mode: 0o600 });
  for (const db of ['argos.db', 'activity.db', 'cache.db']) unlinkSync(join(home, db));
  const missing = await start();
  expect(await missing.request('storage.status', null)).toBe('recovery');
  await expect(missing.request('storage.prepare', 'storage-unlock')).rejects.toThrow();
  expect(existsSync(join(home, 'argos.db'))).toBe(false);
}, 20000);

test('doctor reports locked storage as a running service, not a failed one', async () => {
  await reserveEncryption(home);
  const c = await start();
  expect(await c.request('storage.status', null)).toBe('setup');
  await expect(c.request('doctor', null)).rejects.toThrow('Storage locked.');
  await expect(doctor(home)).resolves.toMatchObject({
    service: 'passed',
    permissions: 'passed',
    storage: 'locked',
    vault: 'unavailable',
  });
});
