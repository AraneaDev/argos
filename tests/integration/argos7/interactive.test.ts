import { stripVTControlCharacters } from 'node:util';
jest.unmock('sqlite3');
import { createProviders } from '../../../src/credentials/providers.js';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { PassThrough } from 'node:stream';
import { createManagement } from '../../../src/policy/session.js';
import { handshake, serve, type LocalClient } from '../../../src/service/protocol.js';
import { createRouter } from '../../../src/service/router.js';
import { openRuntime } from '../../../src/service/runtime.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { managementController } from '../../../src/management/controller.js';
import { interactive, type Answers } from '../../../src/ui/security.js';
import { runTerminal } from '../../../src/terminal/run.js';
import type { Menu } from '../../../src/ui/menu.js';

const secret = 'synthetic-canary';
const recordingLoss = /delete[^"]*history[^"]*pins[^"]*drafts/i;
const warnsAboutLoss = (review: string) => expect(review).toMatch(recordingLoss);
let cleanup: () => Promise<void>;
async function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'argos-ui-'));
  const runtime = await openRuntime(home);
  const service = createDiagnostics(runtime);
  const management = createManagement(runtime, (signal) =>
    managementController(runtime, service, signal)
  );
  const { route } = createRouter('owner', runtime.stores, undefined, management);
  const server = createServer((socket) => serve(socket, 'owner', route, () => undefined));
  const path =
    process.platform === 'win32' ? '\\\\.\\pipe\\' + home.split('\\').pop() : join(home, 'ui.sock');
  server.listen(path);
  await once(server, 'listening');
  const client: LocalClient = await handshake(createConnection(path));
  cleanup = async () => {
    client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    management.close();
    await service.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  };
  let menu: Menu;
  const read = async (operation: string, input: unknown) =>
    (menu = (await client.request('management.read', { operation, input })) as Menu);
  const open = () => read('menu', 'home');
  const find = (label: string) => {
    const choice = menu.items.find((item) => item.label.startsWith(label));
    if (!choice)
      throw Error('Missing ' + label + ' in ' + menu.items.map((item) => item.label).join(', '));
    return choice.key;
  };
  const pick = (label: string, value?: string) => read('choose', { key: find(label), value });
  const apply = async (label: string, answers: Answers = {}, review?: (s: string) => void) => {
    menu = (await interactive(client, 'apply', { key: find(label) }, async (challenge) => {
      const text = JSON.stringify(challenge);
      expect(text).not.toContain(secret);
      review?.(text);
      return answers;
    })) as Menu;
    expect(JSON.stringify(menu)).not.toContain(secret);
    return menu;
  };
  const setup = async () => {
    await interactive(client, 'setup', { mode: 'standard', idleMs: 60000 }, async () => ({}));
    await open();
  };
  return { home, client, service, runtime, setup, open, read, pick, find, apply };
}
afterEach(async () => cleanup?.());

test('socket-bound offline editing, duplication, grouping, explicit diagnosis and revocation', async () => {
  const { setup, open, pick, apply, service, read, find, runtime } = await fixture();
  await expect(open()).rejects.toThrow();
  await setup();
  await pick('New group', 'Project');
  await apply('Create group');
  await pick('New connection');
  await pick('sqlite');
  await pick('Name', 'Demo');
  await pick('File', ':memory:');
  await pick('Group');
  await pick('Project');
  await apply('Save', {}, (s) => expect(s).not.toMatch(recordingLoss));
  const [row] = service.connections.list();
  expect(row).toMatchObject({
    name: 'Demo',
    enabled: false,
    groupId: service.connections.groups()[0].id,
  });
  expect(service.last(row.id)).not.toHaveProperty('observedAt');
  await pick('Demo');
  for (const section of ['Redaction rules', 'Permissions', 'Connection settings']) {
    const info = await pick(section);
    expect(info.information?.length).toBeGreaterThan(0);
    expect(info.items.map((i) => i.label)).toEqual(['Back']);
    await pick('Back');
  }
  const key = find('Edit');
  await pick('Edit');
  await expect(read('choose', { key })).rejects.toThrow();
  await pick('Name', 'Alpha');
  await apply('Save', {}, warnsAboutLoss);
  await pick('Alpha');
  await apply('Test', {}, (s) => expect(s).not.toMatch(recordingLoss));
  expect(service.last(row.id)).toHaveProperty('observedAt');
  await apply('Enable');
  expect(service.connections.discover()).toHaveLength(1);
  const cache = 'connection:' + row.id + ':table';
  runtime.stores.cache.set(cache, 1);
  await apply('Clear cache');
  expect(runtime.stores.cache.get(cache)).toBeUndefined();
  await apply('Disable', {}, warnsAboutLoss);
  await pick('Duplicate');
  await apply('Save');
  await pick('Groups');
  await pick('Project');
  await apply('Enable', {}, (s) => {
    expect(s).toContain('Alpha copy');
    warnsAboutLoss(s);
  });
  expect(service.connections.discover()).toHaveLength(2);
  await open();
  await pick('Alpha');
  service.connections.createGroup('Changed', service.connections.revision());
  await expect(apply('Disable')).rejects.toThrow();
  expect(service.connections.discover()).toHaveLength(2);
});

test('INI import previews first, keeps settings through vault setup and recovers after a failed commit', async () => {
  const { setup, home, pick, apply, service, client, read } = await fixture();
  await setup();
  const source = join(home, 'client.ini');
  const ini =
    '[database.Legacy]\ntype=mysql\nhost=localhost\nusername=test\npassword=' +
    secret +
    '\ndatabase=db\n';
  writeFileSync(source, ini, { mode: 0o600 });
  const start = () => read('menu', { target: 'import', legacyPath: source });
  for (const page of [
    await start(),
    await pick('Working directory', home),
    await pick('Secret provider'),
    await pick('Secret provider'),
  ]) {
    expect(page).toMatchObject({ step: 'import-options' });
    expect(page.items[0].label).toMatch(/^Preview/);
  }
  const locked = await pick('Preview');
  expect(locked).toMatchObject({ step: 'import-vault' });
  expect(locked.items[0].label).toBe('Retry preview');
  expect(locked.items.some((i) => i.confirm)).toBe(false);
  expect(JSON.stringify(locked)).not.toContain(secret);
  await interactive(client, 'vault-create', null, async () => ({ vaultPassword: secret }));
  expect((await pick('Retry preview')).items[0].confirm).toBe(true);
  writeFileSync(source, ini + '; changed\n');
  expect((await apply('Import')).items[0].label).toMatch(/^Preview/);
  expect(service.connections.list()).toEqual([]);
  await pick('Preview');
  await apply('Import');
  expect(service.connections.list()).toMatchObject([{ name: 'Legacy', enabled: false }]);
  await start();
  expect((await pick('Preview')).title).toMatch(/already imported/i);
  expect((await pick('Back to connections')).title).toBe('Manage connections');
});

test('blocked INI preview provides a way to correct settings without a dead confirm action', async () => {
  const { setup, home, pick, service } = await fixture();
  await setup();
  const source = join(home, 'client.ini');
  writeFileSync(source, '[database.Legacy]\ntype=sqlite\nfile=file.db\nunknown_option=true\n', {
    mode: 0o600,
  });
  await pick('Import INI', join(home, 'missing.ini'));
  expect((await pick('Preview')).hint).toMatch(/Cannot read/);
  await pick('INI file', source);
  const blocked = await pick('Preview');
  expect(blocked.items.some((i) => i.confirm)).toBe(false);
  expect(JSON.stringify(blocked)).toContain('unknown_option');
  expect((await pick('Back to settings')).items[0].label).toMatch(/^Preview/);
  writeFileSync(source, '[database.Legacy]\ntype=sqlite\nfile=file.db\n');
  expect((await pick('Preview')).items[0].confirm).toBe(true);
  expect(service.connections.list()).toEqual([]);
});

test('protected URI, guided consent, disabled restore and secret-free export', async () => {
  const { setup, home, pick, apply, service, client, find, open } = await fixture();
  await setup();
  const uri = await pick('Paste URI', 'mysql://user:' + secret + '@localhost/db');
  expect(JSON.stringify(uri)).not.toContain(secret);
  const source = join(home, 'legacy.ini');
  writeFileSync(
    source,
    '[database.Legacy]\ntype=mysql\nhost=localhost\nusername=test\npassword=' +
      secret +
      '\ndatabase=db\n',
    { mode: 0o600 }
  );
  await open();
  await interactive(client, 'vault-create', null, async () => ({ vaultPassword: secret }));
  await pick('Import INI', source);
  await pick('Working directory', home);
  await pick('Preview');
  await expect(
    interactive(client, 'apply', { key: find('Import') }, async () => null)
  ).rejects.toThrow();
  expect(service.connections.list()).toEqual([]);
  await apply('Import', {}, (text) => {
    expect(text).toContain('All clients');
    expect(text).toContain('Legacy');
  });
  const path = join(home, 'export.json');
  await pick('Export', path);
  await apply('Write');
  const data = readFileSync(path, 'utf8');
  expect(data).not.toContain(secret);
  const bundle = JSON.parse(data);
  Object.assign(bundle.connections[0], { id: 'restored', name: 'Again', enabled: true });
  writeFileSync(path, JSON.stringify(bundle));
  await pick('Restore', path);
  await apply('Restore');
  expect(service.connections.get('restored').enabled).toBe(false);
});

test('vault provider, SSH profiles, and replacement after reviewing disabled dependents', async () => {
  const { setup, client, pick, apply, service, open } = await fixture();
  await setup();
  await interactive(client, 'vault-create', null, async () => ({ vaultPassword: secret }));
  await pick('Credentials');
  for (const name of ['Old', 'Next']) {
    await pick('New database');
    await pick('vault');
    await pick('Name', name);
    await apply('Create', { secret });
  }
  await pick('New SSH credential');
  await pick('ssh-agent');
  await pick('Name', 'Agent');
  await apply('Create');
  await pick('New SSH profile');
  await pick('Name', 'Bastion');
  await pick('ssh host', 'jump');
  await pick('ssh username', 'me');
  await pick('Credential');
  await pick('Agent');
  await apply('Create');
  await open();
  for (const name of ['One', 'Two']) {
    await pick('Paste URI', 'mysql://user@localhost/db');
    await pick('Name', name);
    await pick('Database credential');
    await pick('Old');
    await pick('SSH profile');
    await pick('Bastion');
    await apply('Save');
  }
  await pick('Credentials');
  await pick('Old');
  await pick('Replace');
  await apply('Next', {}, (s) => {
    warnsAboutLoss(s);
    expect(s).toContain('One');
    expect(s).toContain('Two');
  });
  await pick('Bastion');
  await pick('Edit profile');
  await pick('ssh host', 'jump2');
  await apply('Update profile', {}, warnsAboutLoss);
  const next = service.references.catalog().credentials.find((c) => c.name === 'Next');
  for (const row of service.connections.list()) {
    expect(row.credentials.database).toEqual(next?.ref);
    expect(row.sshProfileId).toBeTruthy();
  }
});

test('small terminal masks setup and fresh login, cancels and clears on lock', async () => {
  const { client } = await fixture();
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 40, rows: 10 });
  let all = '';
  output.on('data', (data) => (all += data.toString()));
  const running = runTerminal(client, { input, output });
  const wait = async (text: string) => {
    for (let i = 0; i < 300; i++) {
      if (stripVTControlCharacters(all.split('\x1b[2J').pop()!).includes(text)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error('Missing ' + text + ' in ' + all.split('\x1b[2J').pop());
  };
  try {
    input.write('m');
    await wait('Standard');
    input.write('j\r');
    await wait('confirm');
    input.write('y');
    await wait('New password');
    input.write(secret + '\r');
    await wait('Repeat');
    input.write(secret + '\r');
    await wait('New connection');
    input.write('x');
    await wait('Sign in');
    input.write('\r');
    await wait('confirm');
    input.write('y');
    await wait('Management password');
    input.write(secret);
    await wait('••••');
    // Let readline resolve the single byte past its escapeCodeTimeout.
    input.write('\x1b');
    await wait('Cancelled');
    expect(await client.request('management.status', null)).toMatchObject({ authenticated: false });
    expect(all).not.toContain(secret);
    input.write('\r');
    await wait('confirm');
    input.write('y');
    await wait('Management password');
    input.write(secret + '\r');
    await wait('New connection');
    // Security is a dedicated setup section.
    input.write('3\r');
    await wait('Change mode');
    input.write('\r');
    await wait('Change security');
    input.write('\r');
    await wait('confirm');
    input.write('y');
    await wait('Management password');
    input.write(secret + '\r');
    await wait('Sign in');
    expect(await client.request('management.status', null)).toMatchObject({
      mode: 'standard',
      authenticated: false,
    });
    input.write('b');
    await wait('m: manage');
    expect(all).not.toContain(secret);
  } finally {
    input.write('\x03');
    await running;
  }
});

test('failed navigation during review invalidates consent and malformed restores are rejected before display', async () => {
  const { client, setup, service, read, find, pick, open, home } = await fixture();
  await setup();
  await read('menu', { target: 'sqlite', draft: { name: 'Reviewed', file: ':memory:' } });
  const challenge = (await client.request('management.prepare', {
    operation: 'apply',
    input: { key: find('Save') },
  })) as { id: string };
  await expect(
    read('menu', { target: 'sqlite', draft: { name: 'Other', file: ':memory:', host: 'wrong' } })
  ).rejects.toThrow();
  await expect(
    client.request('management.confirm', { id: challenge.id, confirmed: true })
  ).rejects.toThrow();
  expect(service.connections.list()).toHaveLength(0);
  await open();
  const file = join(home, 'wrong.json');
  writeFileSync(
    file,
    JSON.stringify({ version: 1, groups: [], connections: [{ password: secret }] })
  );
  await expect(pick('Restore', file)).rejects.toThrow();
  await expect(read('menu', { target: 'home', role: 'owner' })).rejects.toThrow();
});

test('growing the review window cannot skip earlier pages and a remote lock clears the review', async () => {
  const { client, setup, service } = await fixture();
  await setup();
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 24, rows: 6 });
  let frame = '';
  output.on('data', (data) => (frame = data.toString()));
  const running = runTerminal(client, { input, output });
  const wait = async (text: string) => {
    for (let i = 0; i < 200; i++) {
      if (stripVTControlCharacters(frame).includes(text)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error('Missing ' + text + ' in ' + frame);
  };
  try {
    input.write('m');
    await wait('New connection');
    input.write('\r');
    await wait('Choose adapter');
    input.write('\r');
    // Basic connection fields come first, even on a six-line terminal.
    await wait('Edit · sqlite');
    input.write('\r');
    await wait('enter OK');
    input.write('Demo\r');
    await wait('▎ File');
    input.write('\r');
    await wait('enter OK');
    input.write(':memory:\r');
    await wait('▎ Save offline');
    input.write('s');
    await wait('Review 1/');
    input.write('j');
    await wait('Review 2/');
    output.rows = 10;
    output.emit('resize');
    await wait('Review 1/');
    input.write('y');
    expect(frame).toContain('Review 1/');
    expect(service.connections.list()).toHaveLength(0);
    await client.request('management.lock', null);
    await wait('Management locked');
    expect(frame).not.toContain('Review');
  } finally {
    input.write('\x03');
    await running;
  }
});

test('disconnect during masked entry discards input until acknowledgement before returning the terminal', async () => {
  const { client } = await fixture();
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 60, rows: 10 });
  let frames = '';
  output.on('data', (data) => (frames += data.toString()));
  const running = runTerminal(client, { input, output }, { target: 'home' }).catch(
    (error) => error
  );
  const wait = async (text: string) => {
    for (let i = 0; i < 200; i++) {
      if (frames.split('\x1b[2J').pop()?.includes(text)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error('Missing ' + text);
  };
  try {
    await wait('Standard');
    input.write('j\r');
    await wait('confirm');
    input.write('y');
    await wait('New password');
    input.write(secret);
    client.close();
    await wait('disconnected');
    input.write('q3i' + secret + '\x1b[200~\rq' + secret + '\x1b[201~');
    output.emit('resize');
    expect(input.setRawMode.mock.calls).toEqual([[true]]);
    expect(frames).not.toContain(secret);
    expect(frames.split('\x1b[2J').pop()).not.toContain('New password');
    expect(frames).not.toContain('\x1b[?1049l');
    input.write('\r');
    expect(await running).toEqual(Error('Local service disconnected'));
    expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
    expect(input.listenerCount('data')).toBe(0);
  } finally {
    input.write('\x03');
    await running;
  }
});

test('only an explicit provider check reports local prerequisites and preserves offline editing', async () => {
  const { setup, runtime, pick, apply, service } = await fixture();
  const env: NodeJS.ProcessEnv = { SSH_AUTH_SOCK: secret, PRIVATE: secret };
  const native = jest.fn(async () => {
    throw Error(secret);
  });
  const local = createProviders(runtime.stores.config, { env, native });
  runtime.providers.capabilities = local.capabilities;
  await setup();
  await pick('Credentials');
  await pick('New database');
  expect(native).not.toHaveBeenCalled();
  const db = await pick('Check providers');
  expect(native).toHaveBeenCalledWith('capability');
  expect(JSON.stringify(db)).not.toContain(secret);
  const labels = db.items.map((i) => i.label);
  expect(labels).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^native.*unavailable/i),
      expect.stringMatching(/^vault.*locked/i),
      expect.stringMatching(/^azure-cli.*not found/i),
      expect.stringMatching(/^environment.*reference/i),
    ])
  );
  await pick('azure-cli');
  await pick('Name', 'Cloud offline');
  await apply('Create');
  expect(service.references.catalog().credentials[0].ref.provider).toBe('azure-cli');
  await pick('New SSH');
  expect(native).toHaveBeenCalledTimes(1);
  const ssh = await pick('Check providers');
  expect(JSON.stringify(ssh)).not.toContain(secret);
  expect(ssh.items.map((i) => i.label)).toContainEqual(
    expect.stringMatching(/^ssh-agent.*variable set/i)
  );
  delete env.SSH_AUTH_SOCK;
  const refreshed = await pick('Check providers');
  expect(refreshed.items.map((i) => i.label)).toContainEqual(
    expect.stringMatching(/^ssh-agent.*variable unset/i)
  );
});

test('keyboard import resumes at preview and can unlock a vault without losing the source', async () => {
  const { client, setup, home, service } = await fixture();
  await setup();
  const path = join(home, 'legacy.ini');
  writeFileSync(
    path,
    '[database.Legacy]\ntype=mysql\nhost=localhost\nusername=test\npassword=' +
      secret +
      '\ndatabase=db\n',
    { mode: 0o600 }
  );
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode: jest.fn(),
  });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 67, rows: 13 });
  let frame = '',
    all = '';
  output.on('data', (data) => {
    frame = data.toString();
    all += frame;
  });
  const running = runTerminal(client, { input, output }, { target: 'import', legacyPath: path });
  async function send(keys: string, want: string) {
    if (keys) input.write(keys);
    for (let i = 0; i < 250; i++) {
      if (stripVTControlCharacters(frame).includes(want)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw Error('Expected ' + want + ' in ' + frame);
  }
  try {
    await send('', '▎ Preview');
    await send('jj\r', 'enter: OK');
    await send('\r', '▎ Preview');
    await send('\r', '▎ Create vault');
    await send('\r', 'y: confirm');
    await send('y', 'Vault password');
    await send(secret + '\r', 'Repeat password');
    await send(secret + '\r', 'Review INI');
    expect(service.connections.list()).toHaveLength(0);
    await send('b', '▎ Preview');
    await send('b', 'Manage connections');
    await send('5', '▎ Import INI');
    await send('i', 'enter: OK');
    await send('\x1b', 'Manage connections');
    await send('4', '▎ Redaction profiles');
    await send('p', '▎ Create profile from template');
    await send('\r', 'Choose a starting profile');
    expect(all).not.toContain(secret);
  } finally {
    input.write('\x03');
    await running;
  }
});
