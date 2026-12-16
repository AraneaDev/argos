import type { AsyncEntry } from '@napi-rs/keyring';

export type NativeEntry = Pick<AsyncEntry, 'getSecret' | 'setSecret' | 'deleteCredential'>;

/** Require persistent Secret Service on Linux/WSL. Never fall back to kernel memory. */
export async function nativeEntry(id: string): Promise<NativeEntry> {
  if (!['linux', 'darwin', 'win32'].includes(process.platform))
    throw new Error('Unsupported platform');
  const { AsyncEntry } = await import('@napi-rs/keyring');
  return new AsyncEntry('Argos.v1', id, { linux: { store: 'secret-service' } });
}
