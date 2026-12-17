import { pendingCredentialPrefix as pending } from '../storage/stores.js';
import { randomUUID } from 'node:crypto';
import type { openRuntime } from '../service/runtime.js';
import { stagedRef } from '../credentials/providers.js';

export type Runtime = Awaited<ReturnType<typeof openRuntime>>;
export type Destination = 'native' | 'vault';

const busy = new WeakSet<Runtime['stores']>();

// All importer instances share the service's single staging area. Recovery must
// never race an active writer while it is awaiting the native provider.
/** Hold the import lock through staging and publication. */
export async function exclusive(runtime: Runtime, action: () => Promise<void>) {
  const { stores } = runtime;
  if (busy.has(stores)) throw new Error('Migration in progress');
  busy.add(stores);
  try {
    await action();
  } finally {
    busy.delete(stores);
  }
}

/** Clean pending owners while holding the import lock. */
export async function reconcile({ stores, providers }: Runtime) {
  for (const [key, provider] of stores.config.entries<Destination>(pending)) {
    const owner = key.slice(pending.length);
    const { id } = stagedRef(provider, owner);
    if (stores.config.get('owner:' + id) !== undefined)
      throw new Error('Credential already committed');
    await providers.remove(provider, owner);
    stores.config.delete(key);
  }
}

/** Verify a newly staged value and return its transactional publication step. */
export async function stageCredential(
  { stores, providers }: Runtime,
  provider: Destination,
  value: string
) {
  const owner = randomUUID();
  const key = pending + owner;
  const ref = stagedRef(provider, owner);
  stores.config.set(key, provider);
  const bytes = Buffer.from(value);
  try {
    const written = await providers.stage(provider, owner, bytes);
    if (written.id !== ref.id || written.provider !== provider)
      throw new Error('Unexpected credential');
    const check = await providers.resolveSecret(ref);
    try {
      if (!bytes.equals(check)) throw new Error('Credential verification failed');
    } finally {
      check.fill(0);
    }
  } finally {
    bytes.fill(0);
  }
  return {
    ref,
    commit() {
      if (!stores.config.delete(key)) throw new Error('Missing credential journal');
      stores.config.set('owner:' + ref.id, owner);
    },
  };
}
