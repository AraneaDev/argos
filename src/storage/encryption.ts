import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

export const locked = 'Storage locked. Supply the original key or restore a complete backup.';

/**
 * SQLite only sees opaque indexes and authenticated envelopes in encrypted mode.
 * Schema, file sizes, record counts, lengths and repeated access to an index
 * remain visible. This does not detect deletion or replay of an old snapshot.
 */
export function codec(key: Buffer | undefined, scope: string) {
  const derive = (purpose: string) =>
    key &&
    createHmac('sha256', key)
      .update(scope + ':' + purpose)
      .digest();
  const indexKey = derive('index');
  const dataKey = derive('data');
  function index(name: string) {
    const bytes = Buffer.from(JSON.stringify(name));
    return indexKey ? createHmac('sha256', indexKey).update(bytes).digest() : bytes;
  }
  function seal(bytes: Buffer, id: Buffer) {
    if (!dataKey) return bytes;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
    cipher.setAAD(id);
    return Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  }
  function open(bytes: Buffer, id: Buffer) {
    if (!dataKey) return bytes;
    try {
      const cipher = createDecipheriv('aes-256-gcm', dataKey, bytes.subarray(0, 12));
      cipher.setAAD(id);
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
    } catch {
      throw new Error(locked);
    }
  }
  return {
    index,
    seal,
    open,
    destroy() {
      dataKey?.fill(0);
      indexKey?.fill(0);
    },
  };
}
