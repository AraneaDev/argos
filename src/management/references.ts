import { pendingCredentialPrefix } from '../storage/stores.js';
import { purgeRecording } from '../activity/recording.js';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { stagedRef, type ExternalIdentity, type SecretRef } from '../credentials/providers.js';
import {
  exclusive,
  reconcile,
  stageCredential,
  type Runtime,
  type Destination,
} from '../migration/recovery.js';
import type { DatabaseConfig } from '../types/index.js';
import {
  checkText,
  parseFields,
  sshFields,
  type Connections,
  type ConnectionRecord,
} from './connections.js';

type Slot = 'database' | 'ssh';
interface Credential {
  name: string;
  slot: Slot;
  ref: SecretRef;
}
type SshSecret = Pick<DatabaseConfig, 'ssh_password' | 'ssh_private_key' | 'ssh_passphrase'>;
export type CredentialInput =
  ExternalIdentity | { provider: Destination; value: string | SshSecret };
export interface SshProfile {
  name: string;
  settings: Pick<
    DatabaseConfig,
    | 'ssh_host'
    | 'ssh_port'
    | 'ssh_username'
    | 'ssh_local_host'
    | 'ssh_host_fingerprint'
    | 'ssh_strict_host_key_checking'
    | 'local_port'
  >;
  credential: SecretRef;
}
function fields(value: object, allowed: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw Error('Unsupported reference field');
}
function required(value: string) {
  checkText(value);
  if (!value.trim()) throw Error('Required reference field');
}
function sshSecret(value: SshSecret) {
  fields(value, ['ssh_password', 'ssh_private_key', 'ssh_passphrase']);
  if (
    !(value.ssh_password || value.ssh_private_key) ||
    Object.values(value).some((v) => typeof v !== 'string')
  )
    throw Error('Enter SSH credentials');
  const key = value.ssh_private_key;
  if (
    key &&
    !isAbsolute(key) &&
    !key.startsWith('-----BEGIN') &&
    !key.startsWith('PuTTY-User-Key-File-')
  )
    throw Error('Enter an absolute SSH key path or private key');
  return value;
}
function external(identity: ExternalIdentity, slot: Slot) {
  switch (identity.provider) {
    case 'environment':
      fields(identity, ['provider', 'name']);
      required(identity.name);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(identity.name)) throw Error('Invalid environment name');
      return;
    case 'ssh-agent':
      fields(identity, ['provider']);
      if (slot === 'ssh') return;
      break;
    case 'azure-cli':
      fields(identity, ['provider', 'adapter', 'azure_tenant_id', 'azure_config_dir']);
      if (identity.azure_config_dir !== undefined) {
        required(identity.azure_config_dir);
        if (!isAbsolute(identity.azure_config_dir))
          throw Error('Enter an absolute Azure profile path');
      }
      if (identity.azure_tenant_id !== undefined) required(identity.azure_tenant_id);
      if (slot === 'database' && ['sqlserver', 'postgresql'].includes(identity.adapter)) return;
  }
  throw Error('Incompatible identity');
}

/** Trusted service operations. Renderer sessions confirm changes via referenceForm. */
export function createReferences(
  runtime: Runtime,
  connections: Connections,
  invalidate: (ids: string[]) => void
) {
  const { stores, providers } = runtime,
    store = stores.config;
  const profiles = () =>
    store.entries<SshProfile>('ssh-profile:').map(([key, p]) => ({ ...p, id: key.slice(12) }));
  const credentials = () =>
    store.entries<Credential>('credential:').map(([, entry]) => ({ ...entry, id: entry.ref.id }));
  function catalog() {
    return {
      credentials: credentials(),
      profiles: profiles().map(({ name, id }) => ({ name, id })),
    };
  }
  function checkRevision(expected: number) {
    if (connections.revision() !== expected)
      throw Error('Configuration revision changed. Review again.');
  }
  function credential(ref: SecretRef, slot: Slot) {
    fields(ref, ['id', 'provider']);
    const entry = store.get<Credential>('credential:' + ref.id);
    if (!entry || entry.ref.provider !== ref.provider || entry.slot !== slot)
      throw Error('Invalid credential reference');
    if (ref.provider === 'vault' || ref.provider === 'native') {
      const owner = store.get<string>('owner:' + ref.id);
      if (!owner || stagedRef(ref.provider, owner).id !== ref.id)
        throw Error('Credential unavailable');
    } else {
      const identity = store.get<ExternalIdentity>('identity:' + ref.id);
      if (!identity || identity.provider !== ref.provider) throw Error('Identity unavailable');
      external(identity, slot);
    }
    return entry.ref;
  }
  function profile(input: SshProfile): SshProfile {
    fields(input, ['name', 'settings', 'credential']);
    required(input.name);
    fields(input.settings, sshFields);
    const settings = input.settings;
    if (!settings.ssh_host?.trim() || !settings.ssh_username?.trim())
      throw Error('Missing SSH host or login');
    for (const [key, value] of Object.entries(settings)) {
      if (
        typeof value !==
        (['ssh_port', 'local_port'].includes(key)
          ? 'number'
          : key === 'ssh_strict_host_key_checking'
            ? 'boolean'
            : 'string')
      )
        throw Error('Invalid SSH field');
    }
    const values = Object.fromEntries(Object.entries(settings).map(([k, v]) => [k, String(v)]));
    parseFields(
      { type: 'postgresql', host: 'db', database: 'db', username: 'reader', ...values },
      { database: input.credential, ssh: input.credential }
    );
    return { name: input.name, settings, credential: credential(input.credential, 'ssh') };
  }
  async function createCredential(
    name: string,
    slot: Slot,
    input: CredentialInput,
    expected: number,
    signal?: AbortSignal
  ) {
    required(name);
    if (!['ssh', 'database'].includes(slot)) throw Error('Invalid credential type');
    checkRevision(expected);
    function publish(ref: SecretRef, commit: () => void) {
      signal?.throwIfAborted();
      stores.transaction(() => {
        checkRevision(expected);
        commit();
        store.set('credential:' + ref.id, { name, slot, ref });
        store.set('revision', expected + 1);
      });
      return ref;
    }
    if (input.provider !== 'vault' && input.provider !== 'native') {
      const identity = input as ExternalIdentity;
      external(identity, slot);
      const ref = { provider: identity.provider, id: randomUUID() };
      return publish(ref, () => store.set('identity:' + ref.id, identity));
    }
    const { provider, value } = input;
    const secret =
      slot === 'ssh' && typeof value === 'object'
        ? JSON.stringify(sshSecret(value))
        : slot === 'database' && typeof value === 'string'
          ? value
          : undefined;
    if (!secret) throw Error('Enter a credential');
    let result: SecretRef | undefined;
    await exclusive(runtime, async () => {
      await reconcile(runtime);
      try {
        signal?.throwIfAborted();
        const staged = await stageCredential(runtime, provider, secret);
        result = publish(staged.ref, staged.commit);
      } finally {
        await reconcile(runtime);
      }
    });
    return result!;
  }
  function createProfile(input: SshProfile, expected: number) {
    const id = randomUUID();
    stores.transaction(() => {
      checkRevision(expected);
      store.set('ssh-profile:' + id, profile(input));
      store.set('revision', expected + 1);
    });
    return id;
  }
  function review(id: string) {
    const target = profiles().find((p) => p.id === id) ?? credentials().find((c) => c.id === id);
    if (!target) throw Error('Unknown reference');
    const affected = profiles().filter((p) => p.credential.id === id);
    const ids = new Set([id, ...affected.map((p) => p.id)]);
    const rows = connections
      .list()
      .filter(
        (row) =>
          ids.has(row.sshProfileId ?? '') ||
          row.credentials.database?.id === id ||
          row.credentials.ssh?.id === id
      );
    return {
      target,
      revision: connections.revision(),
      profiles: affected,
      connections: rows.map(({ id, name, enabled }) => ({ id, name, enabled })),
    };
  }
  function azure(config: DatabaseConfig, ref: SecretRef | undefined) {
    if (config.authentication === 'azure-cli') {
      const identity = ref && store.get<ExternalIdentity>('identity:' + ref.id);
      if (
        identity?.provider !== 'azure-cli' ||
        identity.adapter !== (config.type === 'mssql' ? 'sqlserver' : 'postgresql') ||
        identity.azure_tenant_id !== config.azure_tenant_id ||
        identity.azure_config_dir !== config.azure_config_dir
      )
        throw Error('Check Azure identity');
    } else if (ref?.provider === 'azure-cli') throw Error('Incompatible identity');
  }
  function validateReplacement(id: string, input: SecretRef | SshProfile) {
    const { target } = review(id);
    if ('slot' in target && 'provider' in input) return credential(input, target.slot);
    if (!('slot' in target) && !('provider' in input)) return profile(input);
    throw Error('Incompatible reference');
  }
  async function replaceReference(
    id: string,
    revision: number,
    replacement: SecretRef | SshProfile
  ): Promise<string[]> {
    const ids = stores.transaction(() => {
      checkRevision(revision);
      const impact = review(id);
      let ref: SecretRef | undefined;
      if ('slot' in impact.target) {
        if (!('provider' in replacement)) throw Error('Choose a credential');
        ref = credential(replacement, impact.target.slot);
        for (const { id: key, ...p } of impact.profiles)
          store.set('ssh-profile:' + key, { ...p, credential: ref });
      } else {
        if ('provider' in replacement) throw Error('Choose a profile');
        store.set('ssh-profile:' + id, profile(replacement));
      }
      for (const affected of impact.connections) {
        const row = connections.get(affected.id);
        if (ref && row.credentials.ssh?.id === id) row.credentials.ssh = ref;
        if (ref && row.credentials.database?.id === id) {
          azure(row.config, ref);
          row.credentials.database = ref;
        }
        store.set('connection:' + row.id, { ...row, revision: revision + 1 });
      }
      purgeRecording(
        stores,
        impact.connections.map((r) => r.id)
      );
      store.set('revision', revision + 1);
      return impact.connections.map((r) => r.id);
    });
    invalidate(ids);
    return ids;
  }
  async function remove(id: string, revision: number) {
    await exclusive(runtime, async () => {
      stores.transaction(() => {
        checkRevision(revision);
        const impact = review(id);
        if (impact.connections.length || impact.profiles.length)
          throw Error('Reference in use. Reassign first.');
        if ('slot' in impact.target) {
          const { provider } = impact.target.ref;
          if (provider === 'vault' || provider === 'native') {
            credential(impact.target.ref, impact.target.slot);
            const owner = store.get<string>('owner:' + id)!;
            store.set(pendingCredentialPrefix + owner, provider);
            store.delete('owner:' + id);
          } else store.delete('identity:' + id);
          store.delete('credential:' + id);
        } else store.delete('ssh-profile:' + id);
        store.set('revision', revision + 1);
      });
      await reconcile(runtime);
    });
  }
  async function read(ref: SecretRef) {
    const bytes = await providers.resolveSecret(ref);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } finally {
      bytes.fill(0);
    }
  }
  /** Always refetch the row. A diagnostic may intentionally target a disabled connection. */
  async function resolve(snapshot: ConnectionRecord): Promise<DatabaseConfig> {
    const row = connections.get(snapshot.id);
    if (row.revision !== snapshot.revision) throw Error('Connection revision changed');
    const config: DatabaseConfig = {
      ...row.config,
      max_rows: row.extension.max_rows,
      query_timeout: row.extension.query_timeout,
    };
    const { database } = row.credentials;
    let { ssh } = row.credentials;
    if (row.sshProfileId) {
      const p = store.get<SshProfile>('ssh-profile:' + row.sshProfileId);
      if (!p) throw Error('Missing SSH profile');
      Object.assign(config, profile(p).settings);
      ssh = p.credential;
    }
    azure(config, database);
    if (database) {
      credential(database, 'database');
      // The drivers acquire and renew Azure tokens using the checked profile.
      if (database.provider !== 'azure-cli') config.password = await read(database);
    }
    if (Boolean(config.ssh_host) !== Boolean(ssh)) throw Error('Missing SSH configuration');
    if (ssh) {
      credential(ssh, 'ssh');
      const value = await read(ssh);
      if (ssh.provider === 'ssh-agent') config.ssh_agent = value;
      else if (ssh.provider === 'environment') config.ssh_password = value;
      else {
        try {
          Object.assign(config, sshSecret(JSON.parse(value)));
        } catch {
          throw Error('Invalid SSH credential');
        }
      }
    }
    if (connections.get(row.id).revision !== row.revision)
      throw Error('Connection revision changed');
    return config;
  }
  return {
    catalog,
    review,
    validateReplacement,
    createCredential,
    createProfile,
    replaceReference,
    remove,
    resolve,
    revision: connections.revision,
  };
}
export type References = ReturnType<typeof createReferences>;
