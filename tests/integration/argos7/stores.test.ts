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
