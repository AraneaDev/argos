import { AsyncLocalStorage } from 'node:async_hooks';
import { getCiphers } from 'node:crypto';
import {
  rmdirSync,
  closeSync,
  lstatSync,
  openSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensurePrivateHome } from '../service/endpoint.js';
import { codec, locked } from './encryption.js';
import { migrate, schemas, type Schema } from './migrations.js';

type Transaction = <T>(fn: () => T) => T;
export interface Store {
  get<T = unknown>(name: string): T | undefined;
  set(name: string, value: unknown): void;
  delete(name: string): boolean;
  entries<T = unknown>(prefix?: string): [string, T][];
  /** Consume synchronously before writing. Do not retain decoded payloads while scanning large stores. */
  rows<T = unknown>(prefix?: string): IterableIterator<[string, T]>;
  clear(): void;
  transaction: Transaction;
}
export interface Stores {
  config: Store;
  activity: Store;
  cache: Store;
  transaction: Transaction;
  backup(destination: string, newKey?: Uint8Array): void;
  verify(): void;
  checkPermissions(): void;
  restore(source: string): void;
  close(): void;
}

export const pendingCredentialPrefix = 'migration:pending:';
const auditPrefix = 'audit:';
const filenames = ['argos.db', 'activity.db', 'cache.db'];
function inspectFiles(home: string) {
  const paths = filenames.map((name) => join(home, name));
  let count = 0;
  let sidecar = false;
  for (const path of paths) {
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
      if (!stat) continue;
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        (process.platform !== 'win32' && (stat.uid !== process.getuid!() || stat.mode & 0o077))
      )
        throw new Error('Expected private storage file');
      if (suffix) sidecar = true;
      else {
        if (!stat.size) throw new Error(locked);
        count++;
      }
    }
  }
  return { paths, count, sidecar };
}

// Only a committed generation is eligible for publication. A crash before
// the directory rename can leave an unused private temp directory, but no
// partially initialized live database. The service owns startup exclusively.
function prepareFiles(home: string, input: Uint8Array | undefined, existingOnly: boolean) {
  const { paths, count, sidecar } = inspectFiles(home);
  const pending = join(home, '.argos-initializing');
  const publishing = lstatSync(pending, { throwIfNoEntry: false });
  if (!publishing) {
    if (count === 3) return paths;
    if (count || existingOnly || sidecar) throw new Error(locked);
    const temp = mkdtempSync(join(home, '.argos-create-'));
    try {
      const freshPaths = filenames.map((name) => join(temp, name));
      for (const path of freshPaths) closeSync(openSync(path, 'wx', 0o600));
      openPaths(temp, freshPaths, true, input).close();
      renameSync(temp, pending);
    } catch (error) {
      rmSync(temp, { recursive: true, force: true });
      throw error;
    }
  }
  if (existingOnly || sidecar) throw new Error(locked);
  const staged = inspectFiles(ensurePrivateHome(pending));
  if (staged.sidecar || staged.count + count !== 3) throw new Error(locked);
  const sources = paths.map((path, i) => {
    const live = lstatSync(path, { throwIfNoEntry: false });
    const candidate = staged.paths[i];
    if (!!live === !!lstatSync(candidate, { throwIfNoEntry: false })) throw new Error(locked);
    return live ? path : candidate;
  });
  // Authenticate the same generation across both directories before moving
  // any files. Never fill gaps in an unrelated or previously used store.
  openPaths(home, sources, false, input).close();
  sources.forEach((source, i) => {
    if (source !== paths[i]) renameSync(source, paths[i]);
  });
  rmdirSync(pending);
  return paths;
}

function connect(directory: string, input?: Uint8Array, existingOnly = false) {
  if (input && input.length !== 32) throw new Error('Storage locked. Expected a 32-byte key.');
  if (input && !getCiphers().includes('aes-256-gcm'))
    throw new Error('Storage locked. Restore on a runtime with AES-256-GCM support.');
  const home = ensurePrivateHome(directory);
  return openPaths(home, prepareFiles(home, input, existingOnly), false, input);
}

function openPaths(home: string, paths: string[], fresh: boolean, input?: Uint8Array) {
  const db = new DatabaseSync(paths[0]);
  const key = input && Buffer.from(input);
  const codecs: ReturnType<typeof codec>[] = [];
  const context = new AsyncLocalStorage<{ active: boolean }>();
  // The service is the single writer. Cache only non-audit configuration keys
  // in memory, never decoded values or a plaintext index on disk. A successful
  // write updates the working index synchronously, including inside transactions.
  let configNames: Set<string> | undefined;
  let closed = false;
  function check() {
    if (closed || context.getStore()?.active === false)
      throw new Error('Storage transaction ended');
  }
  function transaction<T>(fn: () => T): T {
    check();
    if (db.isTransaction) throw new Error('Nested storage transaction');
    if (fn.constructor.name === 'AsyncFunction')
      throw new Error('Expected synchronous transaction');
    const token = { active: true };
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = context.run(token, fn);
      if (typeof (result as PromiseLike<unknown> | null)?.then === 'function') {
        void Promise.resolve(result).catch(() => undefined);
        throw new Error('Expected synchronous transaction');
      }
      db.exec('COMMIT');
      return result;
    } catch (error) {
      // A prefix read inside the failed transaction may have built the index
      // from uncommitted rows. Rebuild on demand from the rolled-back database.
      configNames = undefined;
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    } finally {
      token.active = false;
    }
  }
  function close() {
    if (closed) return;
    if (db.isTransaction) throw new Error('Transaction in progress');
    closed = true;
    configNames = undefined;
    for (const cipher of codecs) cipher.destroy();
    key?.fill(0);
    db.close();
  }
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY');
    db.prepare('ATTACH DATABASE ? AS activity').run(paths[1]);
    db.prepare('ATTACH DATABASE ? AS cache').run(paths[2]);
    for (const schema of schemas) {
      if (db.prepare(`PRAGMA ${schema}.journal_mode=DELETE`).get()!.journal_mode !== 'delete')
        throw new Error('Rollback journals required');
      db.exec(`PRAGMA ${schema}.synchronous=FULL; PRAGMA ${schema}.secure_delete=ON`);
    }
    const generation = transaction(() => migrate(db, fresh, key));
    function store(schema: Schema) {
      const cipher = codec(key, `argos/v1/${generation}/${schema}/records`);
      codecs.push(cipher);
      const table = schema + '.records';
      function decode<T>(row: Record<string, unknown>): [string, T] {
        const id = Buffer.from(row.id as Uint8Array);
        const data = cipher.open(Buffer.from(row.payload as Uint8Array), id);
        const pair = JSON.parse(data.toString());
        if (
          !Array.isArray(pair) ||
          pair.length !== 2 ||
          typeof pair[0] !== 'string' ||
          !cipher.index(pair[0]).equals(id)
        )
          throw new Error('Invalid storage record');
        return [pair[0], pair[1]];
      }
      function* scan<T>() {
        for (const row of db.prepare('SELECT id,payload FROM ' + table).iterate()) {
          check();
          yield decode<T>(row);
        }
      }
      function* rows<T>(prefix = '') {
        check();
        if (
          schema === 'main' &&
          !auditPrefix.startsWith(prefix) &&
          !prefix.startsWith(auditPrefix)
        ) {
          if (!configNames) {
            const names = new Set<string>();
            for (const [name] of scan()) if (!name.startsWith(auditPrefix)) names.add(name);
            configNames = names;
          }
          const read = db.prepare('SELECT id,payload FROM main.records WHERE id=?');
          for (const name of configNames) {
            check();
            if (name.startsWith(prefix)) yield decode<T>(read.get(cipher.index(name))!);
          }
          return;
        }
        for (const pair of scan<T>()) if (pair[0].startsWith(prefix)) yield pair;
      }
      return {
        transaction,
        rows,
        get<T = unknown>(name: string) {
          check();
          const row = db
            .prepare('SELECT id,payload FROM ' + table + ' WHERE id=?')
            .get(cipher.index(name));
          return row && decode<T>(row)[1];
        },
        set(name: string, value: unknown) {
          check();
          if (typeof name !== 'string' || value === undefined)
            throw new Error('Expected named JSON value');
          const id = cipher.index(name);
          const bytes = Buffer.from(JSON.stringify([name, value]));
          db.prepare('INSERT OR REPLACE INTO ' + table + ' VALUES (?,?)').run(
            id,
            cipher.seal(bytes, id)
          );
          if (schema === 'main' && !name.startsWith(auditPrefix)) configNames?.add(name);
        },
        delete(name: string) {
          check();
          const removed = db
            .prepare('DELETE FROM ' + table + ' WHERE id=?')
            .run(cipher.index(name)).changes;
          if (schema === 'main') configNames?.delete(name);
          return !!removed;
        },
        entries<T = unknown>(prefix = '') {
          return Array.from(rows<T>(prefix));
        },
        clear() {
          check();
          db.exec('DELETE FROM ' + table);
          if (schema === 'main') configNames = new Set();
        },
      };
    }
    const records = { config: store('main'), activity: store('activity'), cache: store('cache') };
    function verify() {
      for (const schema of schemas) {
        if (db.prepare(`PRAGMA ${schema}.integrity_check`).get()!.integrity_check !== 'ok')
          throw new Error('Invalid backup');
      }
      for (const source of Object.values(records)) for (const pair of source.rows()) void pair;
    }
    function replace(source: typeof records) {
      transaction(() => {
        // Both stores are locked for the whole copy. Never transfer authority
        // to delete a staged native credential or overwrite pending cleanup.
        for (const config of [source.config, records.config]) {
          if (config.entries(pendingCredentialPrefix).length)
            throw Error('Credential cleanup pending. Complete recovery before copying.');
        }
        for (const name of ['config', 'activity', 'cache'] as const) {
          records[name].clear();
          for (const [id, value] of source[name].rows()) {
            // A detached backup cannot honor future revocation or retention changes.
            if (name === 'activity' && id.startsWith('recording:')) continue;
            if (name === 'cache' && /^connection:[^:]+:results(?:$|:)/.test(id)) continue;
            records[name].set(id, value);
          }
        }
      });
    }
    return {
      ...records,
      transaction,
      close,
      verify,
      checkPermissions() {
        if (inspectFiles(home).count !== filenames.length) throw Error('Incomplete stores');
      },
      replace,
      backup(destination: string, newKey?: Uint8Array) {
        check();
        if (db.isTransaction) throw new Error('Transaction in progress');
        if (lstatSync(destination, { throwIfNoEntry: false }))
          throw new Error('Backup destination exists');
        const staged = mkdtempSync(destination + '.staging-');
        try {
          const copy = connect(staged, newKey ?? key);
          try {
            transaction(() => copy.replace(records));
          } finally {
            copy.close();
          }
          const reopened = connect(staged, newKey ?? key, true);
          try {
            reopened.verify();
          } finally {
            reopened.close();
          }
          renameSync(staged, destination);
        } catch (error) {
          rmSync(staged, { recursive: true, force: true });
          throw error;
        }
      },
      restore(source: string) {
        check();
        if (ensurePrivateHome(source) === home) throw new Error('Expected independent backup');
        const copy = connect(source, key, true);
        try {
          copy.transaction(() => {
            copy.verify();
            replace(copy);
          });
        } finally {
          copy.close();
        }
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

/**
 * Open the service-owned JSON stores. Supply an external 32-byte key for
 * encryption. To convert a plaintext home, backup to a fresh directory with
 * a key and switch only after backup reopens and verifies it. The original
 * directory remains plaintext and requires separate retention management.
 */
export async function openStores(home: string, key?: Uint8Array): Promise<Stores> {
  return connect(home, key);
}
