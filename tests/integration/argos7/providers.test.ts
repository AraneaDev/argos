import { createServer, type Socket } from 'node:net';
import { once } from 'node:events';
import { AzureCliProfileCredential } from '../../../src/database/azure-credential.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStores, type Stores } from '../../../src/storage/stores.js';
import { createProviders, stagedRef } from '../../../src/credentials/providers.js';

jest.unmock('ssh2');
let home: string;
let stores: Stores;
const key = randomBytes(32);
const owner = randomUUID();
const secret = Buffer.from('synthetic-canary');
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-providers-'));
  stores = await openStores(home);
});
afterEach(() => {
  stores.close();
  rmSync(home, { recursive: true, force: true });
});

test('vault requires its own key across restarts and rejects replacement', async () => {
  const providers = createProviders(stores.config);
  providers.vault.initialize(key);
  const lockedRef = await providers.stage('vault', owner, secret);
  expect(lockedRef).toEqual(stagedRef('vault', owner));
  await expect(providers.stage('vault', owner, randomBytes(5))).rejects.toThrow();
  providers.vault.lock();
  stores.close();
  expect(readFileSync(join(home, 'argos.db')).includes(secret)).toBe(false);
  stores = await openStores(home);
  const { vault, resolveSecret, remove } = createProviders(stores.config);
  await expect(resolveSecret(lockedRef)).rejects.toThrow('locked');
  expect(() => vault.initialize(randomBytes(32))).toThrow();
  expect(() => vault.unlock(randomBytes(32))).toThrow();
  vault.unlock(key);
  await remove('vault', randomUUID());
  expect(await resolveSecret(lockedRef)).toEqual(secret);
  await remove('vault', owner);
  await remove('vault', owner);
  await expect(resolveSecret(lockedRef)).rejects.toThrow();
});

test('WSL without a native store never falls back to another provider', async () => {
  const native = jest.fn(async () => {
    throw new Error('not installed');
  });
  const providers = createProviders(stores.config, { env: { WSL_DISTRO_NAME: 'test' }, native });
  providers.vault.initialize(key);
  expect(native).not.toHaveBeenCalled();
  expect(await providers.capabilities()).toMatchObject({ native: false, vault: true });
  await expect(providers.stage('native', owner, secret)).rejects.toThrow('unavailable');
});

test('external identity unavailable at connection time', async () => {
  const { resolveSecret } = createProviders(stores.config, {
    env: {},
    lookup: () => ({ provider: 'ssh-agent' }),
  });
  await expect(resolveSecret({ provider: 'ssh-agent', id: 'example' })).rejects.toThrow(
    'unavailable'
  );
});

test('explicit connection override reads current service environment each time', async () => {
  const env = { EXAMPLE: 'one' };
  const providers = createProviders(stores.config, {
    env,
    lookup: () => ({ provider: 'environment', name: 'EXAMPLE' }),
  });
  const override = { provider: 'environment', id: 'example' } as const;
  const connection = { credential: override };
  const resolve = () =>
    providers.resolveForConnection(stagedRef('vault', owner), connection.credential);
  expect(Buffer.from(await resolve()).toString()).toBe('one');
  env.EXAMPLE = 'two';
  expect(Buffer.from(await resolve()).toString()).toBe('two');
});

test('native rollback checks ownership after restart and refuses to replace other data', async () => {
  const values = new Map<string, number[]>();
  const native = async (id: string) => ({
    getSecret: async () => values.get(id) ?? null,
    setSecret: async (value: Uint8Array) => {
      values.set(id, [...value]);
    },
    deleteCredential: async () => values.delete(id),
  });
  const first = createProviders(stores.config, { native });
  const ref = await first.stage('native', owner, secret);
  const retry = createProviders(stores.config, { native });
  expect(await retry.resolveSecret(ref)).toEqual(secret);
  const original = values.get(ref.id)!;
  values.set(ref.id, [...randomBytes(64)]);
  await expect(retry.stage('native', owner, secret)).rejects.toThrow('exists');
  await expect(retry.remove('native', owner)).rejects.toThrow('ownership');
  await expect(retry.resolveSecret(ref)).rejects.toThrow('unavailable');
  expect(values.size).toBe(1);
  values.set(ref.id, original);
  await retry.remove('native', owner);
  await retry.remove('native', owner);
  expect(values.size).toBe(0);
});

test('vault authenticates the reference as well as ciphertext', async () => {
  const providers = createProviders(stores.config);
  providers.vault.initialize(key);
  const a = await providers.stage('vault', owner, secret);
  const b = await providers.stage('vault', randomUUID(), randomBytes(32));
  stores.config.set('vault:v1:' + a.id, stores.config.get('vault:v1:' + b.id));
  await expect(providers.resolveSecret(a)).rejects.toThrow('locked');
  await expect(providers.remove('vault', owner)).rejects.toThrow('locked');
});

test('Azure tokens are requested on use from the selected profile without caching', async () => {
  const token = jest
    .spyOn(AzureCliProfileCredential.prototype, 'getToken')
    .mockResolvedValueOnce({ token: 'first', expiresOnTimestamp: Date.now() + 60000 })
    .mockRejectedValueOnce(new Error(secret.toString()));
  try {
    const providers = createProviders(stores.config, {
      lookup: () => ({ provider: 'azure-cli', adapter: 'postgresql', azure_config_dir: home }),
    });
    const ref = { provider: 'azure-cli', id: 'profile' } as const;
    expect(token).not.toHaveBeenCalled();
    expect(await providers.resolveSecret(ref)).toEqual(Buffer.from('first'));
    expect(token).toHaveBeenCalledWith('https://ossrdbms-aad.database.windows.net/.default');
    await expect(providers.resolveSecret(ref)).rejects.toThrow('Identity unavailable');
    expect(token).toHaveBeenCalledTimes(2);
  } finally {
    token.mockRestore();
  }
});

test('timeout closes the connection to a silent SSH agent', async () => {
  const path =
    process.platform === 'win32'
      ? String.raw`\\.\pipe\argos-${randomUUID()}`
      : join(home, 'agent.sock');
  let peer: Socket | undefined;
  let received = false;
  const server = createServer((socket) => {
    peer = socket;
    socket.on('data', () => {
      received = true;
    });
  });
  server.listen(path);
  await once(server, 'listening');
  try {
    const providers = createProviders(stores.config, {
      env: { SSH_AUTH_SOCK: path },
      lookup: () => ({ provider: 'ssh-agent' }),
    });
    await expect(providers.resolveSecret({ provider: 'ssh-agent', id: 'silent' })).rejects.toThrow(
      'unavailable'
    );
    expect(received).toBe(true);
    if (!peer!.destroyed) await once(peer!, 'close', { signal: AbortSignal.timeout(1000) });
    expect(peer!.destroyed).toBe(true);
  } finally {
    peer?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 12000);
