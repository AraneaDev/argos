import { getCiphers, randomBytes } from 'node:crypto';
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { derive } from '../policy/password.js';
import { claim, endpoint, ensurePrivateHome } from '../service/endpoint.js';
import { locked } from './encryption.js';
import type { Stores } from './stores.js';

const metadata = 'storage.kdf';
const setup = 'pending';
const intent = '.argos-encrypting';
const locks = ['service.lock', 'service.lock-journal'];
const databases = ['argos.db', 'activity.db', 'cache.db'];
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
export const protection = [
  'Encrypt configuration, activity and cache records with a separate storage passphrase.',
  'SQLite schema, file sizes, record counts, lengths, index reuse, mode, salt and generation ID remain visible.',
  'Deletion and replay are not detected. Keep the passphrase separately. Loss prevents recovery.',
];

/** Reserve only an empty private home. The same lock excludes concurrent service startup. */
export async function reserveEncryption(directory: string) {
  const home = ensurePrivateHome(directory);
  if (readdirSync(home).length) throw Error('Expected empty home');
  // Even an empty intent file blocks a plaintext first open after interruption.
  // Never publish storage.kdf until we hold the same lock as the service.
  writeFileSync(join(home, intent), '', { flag: 'wx', mode: 0o600, flush: true });
  const address = endpoint(home);
  // CLI setup runs before the detached owner applies its private umask.
  writeFileSync(join(home, 'service.lock'), '', { flag: 'wx', mode: 0o600 });
  const lock = await claim(home, address);
  try {
    if (readdirSync(home).some((file) => file !== intent && !locks.includes(file)))
      throw Error('Expected empty home');
    writeFileSync(join(home, metadata), setup, { flag: 'wx', mode: 0o600, flush: true });
    rmSync(join(home, intent));
  } finally {
    lock.close();
  }
}

function read(home: string) {
  const path = join(home, metadata);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) {
    // An owner that already started publishing before the intent appeared
    // won the race. Leave its existing generation and recovery path intact.
    if (
      exists(join(home, intent)) &&
      !exists(join(home, '.argos-initializing')) &&
      !databases.some((file) => exists(join(home, file)))
    )
      throw Error(locked);
    return;
  }
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > 64 ||
    (process.platform !== 'win32' && (stat.uid !== process.getuid!() || stat.mode & 0o077)) ||
    !getCiphers().includes('aes-256-gcm')
  )
    throw Error(locked);
  const data = readFileSync(path, 'utf8');
  if (data === setup) {
    if (
      readdirSync(home).some(
        (name) =>
          ![
            metadata,
            intent,
            ...locks,
            'service.sock',
            'service.pipe',
            'service.pipe.new',
          ].includes(name)
      )
    )
      throw Error(locked);
    return setup;
  }
  if (
    !/^v1:[a-f0-9]{32}$/.test(data) ||
    (!databases.every((file) => exists(join(home, file))) &&
      !exists(join(home, '.argos-initializing')))
  )
    throw Error(locked);
  return data.slice(3);
}

/** No metadata permits legacy open only. Existing encrypted stores still reject a missing key. */
export function storageMode(home: string) {
  try {
    const value = read(home);
    return value === undefined ? 'plain' : value === setup ? 'setup' : 'locked';
  } catch {
    return 'recovery';
  }
}

let deriving = false;
async function withKey<T>(
  password: unknown,
  salt: string,
  signal: AbortSignal,
  use: (key: Buffer) => Promise<T>
) {
  if (deriving) throw Error('Authentication busy');
  deriving = true;
  let key: Buffer | undefined;
  try {
    key = await derive('storage', password, salt);
    signal.throwIfAborted();
    return await use(key);
  } finally {
    key?.fill(0);
    deriving = false;
  }
}

/** Bind setup to a reservation and unlock to an existing generation. The key never leaves the owner. */
export async function unlockStorage<T>(
  home: string,
  fresh: boolean,
  password: unknown,
  signal: AbortSignal,
  expires: number,
  open: (key: Buffer) => Promise<T>
) {
  const before = read(home);
  if (!before || fresh !== (before === setup)) throw Error(locked);
  const salt = fresh ? randomBytes(16).toString('hex') : before;
  return withKey(password, salt, signal, async (key) => {
    if (read(home) !== before || performance.now() >= expires) throw Error(locked);
    if (fresh) {
      // Persist the salt before SQLite publication. A crash can require recovery, never a plaintext retry.
      const path = join(home, metadata);
      writeFileSync(path + '.new', 'v1:' + salt, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(path + '.new', path);
    }
    return open(key);
  });
}

/** Check the target during review and again at publication. Never overwrite another home. */
export function checkDestination(destination: string) {
  if (
    !isAbsolute(destination) ||
    exists(destination) ||
    [...databases, metadata, ...locks].some((name) => exists(join(dirname(destination), name)))
  )
    throw Error('Expected a new absolute destination outside managed homes');
  endpoint(destination);
}

/** Publish a self-contained, independently keyed copy only after backup reopens and verifies it. */
export async function encryptedBackup(
  stores: Stores,
  destination: string,
  password: unknown,
  signal: AbortSignal,
  check: () => void
) {
  const salt = randomBytes(16).toString('hex');
  return withKey(password, salt, signal, async (key) => {
    check();
    checkDestination(destination);
    const parent = mkdtempSync(destination + '.encrypted-');
    try {
      const copy = join(parent, 'copy');
      stores.backup(copy, key);
      writeFileSync(join(copy, metadata), 'v1:' + salt, { flag: 'wx', mode: 0o600, flush: true });
      if (read(copy) !== salt) throw Error(locked);
      checkDestination(destination);
      renameSync(copy, destination);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
}
