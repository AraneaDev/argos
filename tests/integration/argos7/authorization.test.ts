import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { authorize, createManagement } from '../../../src/policy/session.js';
import { handshake, serve, type Session, type LocalClient } from '../../../src/service/protocol.js';
import { createRouter } from '../../../src/service/router.js';
import { openRuntime } from '../../../src/service/runtime.js';
import { interactive } from '../../../src/ui/security.js';

const password = 'synthetic-management',
  secret = 'synthetic-vault';
let cleanup: () => Promise<void>;
async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'argos-auth-'));
  const runtime = await openRuntime(home);
  let now = 1000;
  let count = 0;
  const revoked = jest.fn();
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const manager = createManagement(
    runtime,
    (signal) => {
      signal.addEventListener('abort', revoked);
      return {
        read: () => count,
        prepare: (operation, input) => ({
          action: operation === 'show' ? 'reveal' : 'approve',
          review: input,
          run: async (signal) => {
            if (operation === 'wait') {
              started();
              await once(signal, 'abort');
              return 'sensitive';
            }
            return ++count;
          },
        }),
      };
    },
    () => now
  );
  const service = createDiagnostics(runtime);
  const { route } = createRouter(
    'owner',
    runtime.stores,
    undefined,
    manager,
    service.approvals,
    service
  );
  const path =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + home.split('\\').pop()
      : join(home, 'auth.sock');
  const server = createServer((socket) => serve(socket, 'owner', route, () => undefined));
  server.listen(path);
  await once(server, 'listening');
  const clients: LocalClient[] = [];
  async function connect() {
    const client = await handshake(createConnection(path));
    clients.push(client);
    return client;
  }
  const a = await connect(),
    b = await connect();
  cleanup = async () => {
    clients.forEach((c) => c.close());
    await new Promise<void>((resolve) => server.close(() => resolve()));
    manager.close();
    await service.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  };
  const perform = (
    operation: string,
    input: unknown = null,
    answers: Record<string, string> = {},
    client = a
  ) => interactive(client, operation, input, async () => answers);
  const setup = (mode: string) =>
    perform('setup', { mode, idleMs: 60000 }, mode === 'standard' ? {} : { newPassword: password });
  return {
    a,
    b,
    setup,
    perform,
    runtime,
    revoked,
    running,
    advance: () => {
      now += 30001;
    },
    count: () => count,
  };
}
afterEach(async () => cleanup?.());
test('no caller role or reusable confirmation, Standard requires explicit interaction', async () => {
  const { a, b, setup, perform, count, revoked } = await fixture();
  const mcpSession = {} as Session;
  await expect(authorize(mcpSession, 'approve')).rejects.toThrow();
  await expect(b.request('management.read', { role: 'admin' })).rejects.toThrow();
  await setup('standard');
  await expect(b.request('management.read', { operation: 'list', input: null })).rejects.toThrow();
  const challenge = (await a.request('management.prepare', {
    operation: 'decide',
    input: 'review',
  })) as { id: string };
  const answer = { id: challenge.id, confirmed: true };
  await expect(b.request('management.confirm', answer)).rejects.toThrow();
  expect(count()).toBe(0);
  await expect(a.request('management.confirm', answer)).resolves.toBe(1);
  await expect(a.request('management.confirm', answer)).rejects.toThrow();
  await expect(interactive(a, 'decide', null, async () => null)).rejects.toThrow();
  await expect(perform('show')).rejects.toThrow();
  await a.request('management.logout', null);
  expect(revoked).toHaveBeenCalledTimes(1);
  await expect(perform('decide')).rejects.toThrow();
});
test('Protected idle expires through helper polling and ordinary MCP remains usable', async () => {
  const { a, b, setup, perform, advance, revoked } = await fixture();
  const expectDiscovery = () =>
    expect(
      a.request('tool', { name: 'sql_list_databases', args: {}, expectedRevision: 0 })
    ).resolves.toMatchObject({ isError: false, content: [{ type: 'text', text: '[]' }] });
  await setup('protected');
  await perform('decide');
  advance();
  await a.request('changes', null);
  await a.request('management.status', null);
  advance();
  await expect(perform('decide')).rejects.toThrow();
  expect(revoked).toHaveBeenCalled();
  await expectDiscovery();
  await expect(perform('login', null, { password: 'wrong' })).rejects.toThrow();
  await perform('login', null, { password });
  await expect(perform('security', { mode: 'standard', idleMs: 60000 })).rejects.toThrow();
  await perform('login', null, { password }, b);
  await perform('security', { mode: 'standard', idleMs: 60000 }, { password });
  await expect(perform('decide', null, {}, b)).rejects.toThrow();
  await expectDiscovery();
});
test('Strict fresh authorization and mandatory metadata audit', async () => {
  const { setup, perform, runtime, count } = await fixture();
  await setup('strict');
  await expect(perform('decide')).rejects.toThrow();
  await perform('decide', 'select synthetic', { password });
  await expect(perform('show', null, { password: 'wrong' })).rejects.toThrow(
    'Password not accepted'
  );
  const log = JSON.stringify(runtime.stores.config.entries('audit:'));
  expect(log).toContain('denied');
  expect(log).not.toContain('synthetic');
  jest.spyOn(runtime.stores.config, 'set').mockImplementationOnce(() => {
    throw Error('full');
  });
  await expect(perform('decide', null, { password })).rejects.toThrow(/audit/);
  expect(count()).toBe(1);
});
test('Standard reveal challenges the independent vault, lock revokes sessions only', async () => {
  const { setup, perform, a, runtime } = await fixture();
  await setup('standard');
  await perform('vault-create', null, { vaultPassword: secret });
  await expect(perform('show', null, { vaultPassword: password })).rejects.toThrow();
  await perform('show', null, { vaultPassword: secret });
  await a.request('management.lock', null);
  expect(runtime.providers.vault.unlocked).toBe(true);
  await perform('login');
  await perform('vault-lock');
  await perform('vault-unlock', null, { vaultPassword: secret });
  expect(runtime.providers.vault.unlocked).toBe(true);
});

test('revocation suppresses in-flight replies, disconnect clears the new session', async () => {
  const { a, b, setup, perform, running, revoked } = await fixture();
  await setup('standard');
  await perform('login', null, {}, b);
  const waiting = expect(perform('wait')).rejects.toThrow('Service operation failed');
  await running;
  await b.request('management.lock', null);
  await waiting;
  expect(revoked).toHaveBeenCalledTimes(2);
  await perform('login');
  const disconnected = new Promise<void>((resolve) => revoked.mockImplementationOnce(resolve));
  a.close();
  await disconnected;
  expect(revoked).toHaveBeenCalledTimes(3);
});

test('expired challenges cannot run and upgrades require a new login', async () => {
  const { a, setup, advance, perform, count } = await fixture();
  await setup('standard');
  await expect(
    interactive(a, 'decide', null, async () => {
      for (let i = 0; i < 4; i++) advance();
      return {};
    })
  ).rejects.toThrow('Review expired');
  expect(count()).toBe(0);
  await perform('security', { mode: 'strict', idleMs: 60000 }, { newPassword: password });
  await expect(perform('decide', null, { password })).rejects.toThrow();
  await perform('login', null, { password });
  await perform('decide', null, { password });
  expect(count()).toBe(1);
});

test('duplicate setup and vault creation leave existing state intact', async () => {
  const { setup, perform, runtime } = await fixture();
  await setup('standard');
  await expect(setup('standard')).rejects.toThrow();
  await perform('vault-create', null, { vaultPassword: secret });
  await expect(perform('vault-create', null, { vaultPassword: 'overwrite' })).rejects.toThrow();
  expect(runtime.providers.vault.unlocked).toBe(true);
});
