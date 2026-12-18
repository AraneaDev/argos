import { createProviders } from '../../../src/credentials/providers.js';
import { stageCredential, reconcile } from '../../../src/migration/recovery.js';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStores, type Stores } from '../../../src/storage/stores.js';

let home: string;
let stores: Stores;
const key = randomBytes(32);
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'argos-test-'));
});
afterEach(() => {
  stores?.close();
  rmSync(home, { recursive: true, force: true });
});

test('one synchronous transaction rolls back every store', async () => {
  stores = await openStores(home);
  stores.config.set('a', 1);
  expect(() =>
    stores.transaction(() => {
      stores.config.set('a', 2);
      stores.activity.set('b', null);
      stores.cache.set('c', false);
      throw new Error('abort');
    })
  ).toThrow('abort');
  expect(stores.config.entries()).toEqual([['a', 1]]);
  expect(stores.activity.entries()).toEqual([]);
  expect(stores.cache.entries()).toEqual([]);
  expect(() =>
    stores.config.transaction(async () => {
      stores.config.clear();
    })
  ).toThrow('synchronous');
  expect(() =>
    stores.transaction(() => {
      stores.config.set('a', 2);
      return Promise.resolve().then(() => stores.config.set('a', 3));
    })
  ).toThrow('synchronous');
  await Promise.resolve();
  expect(stores.config.get('a')).toBe(1);
});

test('an unsupported upgrade leaves the original databases untouched', async () => {
  stores = await openStores(home, key);
  stores.config.set('id', 1);
  stores.close();
  const db = new DatabaseSync(join(home, 'cache.db'));
  db.exec('PRAGMA user_version=999');
  db.close();
  const snapshot = () => readdirSync(home).map((file) => readFileSync(join(home, file)));
  const before = snapshot();
  await expect(openStores(home, key)).rejects.toThrow('version');
  expect(snapshot()).toEqual(before);
});

test('encrypted reopen rejects lost or wrong keys and missing files', async () => {
  const encryptedHome = home;
  stores = await openStores(home, key);
  stores.config.set('id', { name: 'fixture' });
  stores.close();
  await expect(openStores(encryptedHome)).rejects.toThrow('locked');
  await expect(openStores(home, randomBytes(32))).rejects.toThrow('locked');
  stores = await openStores(home, key);
  expect(stores.config.get('id')).toEqual({ name: 'fixture' });
  stores.close();
  unlinkSync(join(home, 'argos.db'));
  await expect(openStores(home)).rejects.toThrow('locked');
  expect(readdirSync(home)).not.toContain('argos.db');
});

test('live journals, temp files and verified backups contain no application plaintext', async () => {
  const canary = 'private-canary-29712';
  const backup = join(home, 'backup');
  const scan = () => {
    const files = readdirSync(home, { recursive: true, encoding: 'utf8' })
      .map((file) => join(home, file))
      .filter((file) => statSync(file).isFile());
    for (const file of files) {
      expect(readFileSync(file).includes(canary)).toBe(false);
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o077).toBe(0);
    }
    return files;
  };
  stores = await openStores(home, key);
  for (const store of [stores.config, stores.activity, stores.cache])
    store.set(canary, canary.repeat(500));
  stores.backup(backup);
  stores.transaction(() => {
    for (const store of [stores.config, stores.activity, stores.cache]) store.clear();
    expect(scan().filter((file) => file.endsWith('-journal'))).toHaveLength(3);
  });
  stores.restore(backup);
  expect(stores.cache.get(canary)).toBe(canary.repeat(500));
  scan();
  const db = new DatabaseSync(join(backup, 'cache.db'));
  db.exec('UPDATE records SET payload=zeroblob(50)');
  db.close();
  stores.config.set('after', 1);
  expect(() => stores.restore(backup)).toThrow();
  expect(stores.config.get('after')).toBe(1);
});

test('plain stores require explicit conversion', async () => {
  stores = await openStores(home);
  const destination = join(home, 'converted');
  stores.config.set('a', 1);
  stores.backup(destination, key);
  stores.close();
  await expect(openStores(home, key)).rejects.toThrow('conversion');
  await expect(openStores(destination)).rejects.toThrow('locked');
  stores = await openStores(destination, key);
  expect(stores.config.get('a')).toBe(1);
});

test('retry after second file creation fails on initial open', async () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const open = fs.openSync;
  const fault = jest.spyOn(fs, 'openSync').mockImplementation((path, flags, mode) => {
    if (String(path).endsWith('activity.db') && flags === 'wx') throw new Error('disk full');
    return open(path, flags, mode);
  });
  try {
    await expect(openStores(home, key)).rejects.toThrow('disk full');
  } finally {
    fault.mockRestore();
  }
  stores = await openStores(home, key);
  expect(stores.config.entries()).toEqual([]);
});

test('retry interrupted publication only with originating key', async () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const rename = fs.renameSync;
  const fault = jest.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(to) === join(home, 'activity.db')) throw new Error('interrupted');
    rename(from, to);
  });
  try {
    await expect(openStores(home, key)).rejects.toThrow('interrupted');
  } finally {
    fault.mockRestore();
  }
  await expect(openStores(home)).rejects.toThrow('locked');
  stores = await openStores(home, key);
  expect(readdirSync(home).sort()).toEqual(['activity.db', 'argos.db', 'cache.db']);
});

test('a backup cannot inherit cleanup authority over a native credential being staged', async () => {
  stores = await openStores(home, key);
  let begin!: () => void, complete!: () => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const finish = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const entries = new Map<string, number[]>();
  const native = async (id: string) => ({
    getSecret: async () => entries.get(id) ?? null,
    setSecret: async (bytes: Uint8Array) => {
      entries.set(id, [...bytes]);
      begin();
      await finish;
    },
    deleteCredential: async () => entries.delete(id),
  });
  const providers = createProviders(stores.config, { native });
  const creating = stageCredential(
    { stores, providers, close: stores.close },
    'native',
    'synthetic'
  );
  const backup = join(home, 'backup');
  await started;
  try {
    expect(() => stores.backup(backup)).toThrow(/credential/i);
    expect(readdirSync(home).filter((name) => name.startsWith('backup'))).toEqual([]);
  } finally {
    complete();
  }
  const staged = await creating;
  stores.transaction(staged.commit);
  stores.backup(backup);
  const copy = await openStores(backup, key);
  try {
    await reconcile({
      stores: copy,
      providers: createProviders(copy.config, { native }),
      close: copy.close,
    });
    expect(await providers.resolveSecret(staged.ref)).toEqual(Buffer.from('synthetic'));
  } finally {
    copy.close();
  }
});

test('restore rejects pending cleanup in either home and backup rejects interrupted cleanup', async () => {
  stores = await openStores(home, key);
  const backup = join(home, 'copy');
  const pending = 'migration:pending:cleanup';
  stores.backup(backup);
  stores.config.set(pending, 'vault');
  expect(() => stores.restore(backup)).toThrow(/credential/i);
  expect(() => stores.backup(join(home, 'new'))).toThrow(/credential/i);
  expect(stores.config.delete(pending)).toBe(true);
  const old = await openStores(backup, key);
  old.config.set(pending, 'native');
  old.close();
  stores.config.set('sentinel', 1);
  expect(() => stores.restore(backup)).toThrow(/credential/i);
  expect(stores.config.get('sentinel')).toBe(1);
});

test.each([false, true])(
  'config prefix reads skip audit payloads across transactions and reopen (encrypted %s)',
  async (encrypted) => {
    const storageKey = encrypted ? key : undefined;
    stores = await openStores(home, storageKey);
    const list = () => stores.config.entries('connection:');
    stores.config.set('connection:a', 1);
    list();
    stores.transaction(() => {
      for (let i = 0; i < 1000; i++) stores.config.set('audit:' + i, i);
      stores.config.set('connection:b', 2);
    });
    function checkReads() {
      const parse = jest.spyOn(JSON, 'parse');
      try {
        const rows = list();
        expect(parse.mock.calls.length).toBeLessThan(10);
        expect(rows.sort()).toEqual([
          ['connection:a', 1],
          ['connection:b', 2],
        ]);
      } finally {
        parse.mockRestore();
      }
    }
    checkReads();
    expect(() =>
      stores.transaction(() => {
        stores.config.clear();
        stores.config.set('connection:c', 3);
        expect(list()).toEqual([['connection:c', 3]]);
        throw Error('abort');
      })
    ).toThrow('abort');
    expect(list().sort()).toEqual([
      ['connection:a', 1],
      ['connection:b', 2],
    ]);
    const backup = join(home, 'copy');
    stores.backup(backup);
    stores.config.delete('connection:a');
    expect(list()).toEqual([['connection:b', 2]]);
    stores.restore(backup);
    checkReads();
    stores.close();
    stores = await openStores(home, storageKey);
    expect(list().sort()).toEqual([
      ['connection:a', 1],
      ['connection:b', 2],
    ]);
    checkReads();
    expect(stores.config.entries('audit:')).toHaveLength(1000);
    expect(stores.config.entries()).toHaveLength(1002);
  }
);
