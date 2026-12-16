import { codec, locked } from '../storage/encryption.js';
import type { Store } from '../storage/stores.js';

const prefix = 'vault:v1:';
const check = prefix + 'check';

/** Supply independent high-entropy key material, never a password or management verifier. */
export function createVault(config: Store) {
  let expected: string | undefined;
  let active: ReturnType<typeof codec> | undefined;
  function lock() {
    active?.destroy();
    active = undefined;
    expected = undefined;
  }
  function connect(key: Uint8Array, initialize: boolean) {
    lock();
    if (key.length !== 32) throw new Error(locked);
    const copy = Buffer.from(key);
    const candidate = codec(copy, prefix);
    copy.fill(0);
    try {
      const verifier = config.get<string>(check);
      if (initialize) {
        if (verifier !== undefined || config.entries(prefix).length)
          throw new Error('Vault exists');
        config.set(check, candidate.seal(Buffer.alloc(0), Buffer.from(check)).toString('base64'));
      } else {
        if (!verifier) throw new Error(locked);
        candidate.open(Buffer.from(verifier, 'base64'), Buffer.from(check));
      }
      expected = config.get<string>(check);
      active = candidate;
    } catch (error) {
      candidate.destroy();
      throw error;
    }
  }
  function requireKey() {
    if (active && config.get(check) !== expected) lock();
    if (!active) throw new Error('Vault locked. Unlock with the original vault key.');
    return active;
  }
  function read(id: string) {
    const cipher = requireKey();
    const data = config.get<string>(prefix + id);
    if (data === undefined) return null;
    return cipher.open(Buffer.from(data, 'base64'), Buffer.from(id));
  }
  return {
    lock,
    initialize: (key: Uint8Array) => connect(key, true),
    unlock: (key: Uint8Array) => connect(key, false),
    get unlocked() {
      return !!active;
    },
    read,
    write(id: string, value: Buffer) {
      const cipher = requireKey();
      if (config.get(prefix + id) !== undefined) throw new Error('Credential exists');
      config.set(prefix + id, cipher.seal(value, Buffer.from(id)).toString('base64'));
    },
    delete(id: string) {
      requireKey();
      config.delete(prefix + id);
    },
  };
}
