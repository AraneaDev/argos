import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { codec, locked } from './encryption.js';

export const schemas = ['main', 'activity', 'cache'] as const;
export type Schema = (typeof schemas)[number];

/** Run all upgrades inside the caller's single multi-file rollback transaction. */
export function migrate(db: DatabaseSync, fresh: boolean, key?: Buffer) {
  let generation = fresh ? randomUUID().toString() : undefined;
  const mode = key ? 'aes-256-gcm' : 'plain';
  for (const schema of schemas) {
    const version = db.prepare(`PRAGMA ${schema}.user_version`).get()!.user_version;
    if (fresh) {
      if (version !== 0) throw new Error(locked);
      db.exec(`CREATE TABLE ${schema}.metadata (generation TEXT PRIMARY KEY,mode TEXT,proof BLOB) STRICT;
 CREATE TABLE ${schema}.records(id BLOB PRIMARY KEY,payload BLOB NOT NULL) STRICT;
 PRAGMA ${schema}.user_version=1`);
    } else if (version !== 1)
      throw new Error('Unsupported storage version. Restore a compatible backup.');

    const meta = fresh ? undefined : db.prepare(`SELECT * FROM ${schema}.metadata`).get();
    if (!fresh) {
      if (!meta || typeof meta.generation !== 'string') throw new Error(locked);
      generation ??= meta.generation;
      if (generation !== meta.generation) throw new Error(locked);
      if (meta.mode !== mode)
        throw new Error(
          meta.mode === 'plain' ? 'Explicit conversion to a new encrypted home required' : locked
        );
    }
    const proof = codec(key, `argos/v1/${generation}/${schema}/header`);
    const marker = Buffer.from('argos/v1/' + schema);
    try {
      if (fresh) {
        db.prepare(`INSERT INTO ${schema}.metadata VALUES (?,?,?)`).run(
          generation!,
          mode,
          proof.seal(marker, marker)
        );
      } else if (!proof.open(Buffer.from(meta!.proof as Uint8Array), marker).equals(marker))
        throw new Error(locked);
    } finally {
      proof.destroy();
    }
    db.prepare(`SELECT id,payload FROM ${schema}.records LIMIT 0`).all();
  }
  return generation!;
}
