import type { Duplex } from 'node:stream';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { azureAccessToken } from '../database/azure-credential.js';
import type { Store } from '../storage/stores.js';
import { nativeEntry, type NativeEntry } from './native.js';
import { createVault } from './vault.js';

type Managed = 'native' | 'vault';
export type ExternalIdentity =
  | { provider: 'environment'; name: string }
  | {
      provider: 'azure-cli';
      adapter: 'postgresql' | 'sqlserver';
      azure_tenant_id?: string;
      azure_config_dir?: string;
    }
  | { provider: 'ssh-agent' };
export interface SecretRef {
  provider: Managed | ExternalIdentity['provider'];
  id: string;
}
interface Options {
  env?: NodeJS.ProcessEnv;
  native?: (id: string) => Promise<NativeEntry>;
  /** Look up trusted connection metadata by opaque ID. Never accept names from a client ref. */
  lookup?: (ref: SecretRef) => ExternalIdentity | undefined;
}

// Journal one fresh random UUID per entry before writing. Retain the owner for
// deletion, never use a connection ID, path or the public reference as owner.
function ownershipProof(provider: Managed, owner: string) {
  if (
    !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(owner) ||
    (provider !== 'native' && provider !== 'vault')
  )
    throw new Error('Invalid credential owner');
  return createHash('sha256').update(['owner', provider, owner].join(':')).digest();
}
/** Compute the ref before writing so crash cleanup can journal its owner. */
export function stagedRef(provider: Managed, owner: string): SecretRef {
  return {
    provider,
    id: createHash('sha256').update(ownershipProof(provider, owner)).digest('hex'),
  };
}

// Discovery checks local prerequisites only. Sign-in is checked on use.
function hasAzureCli(env: NodeJS.ProcessEnv) {
  const names = process.platform === 'win32' ? ['az.cmd', 'az.exe'] : ['az'];
  return (env.PATH ?? '').split(delimiter).some(
    (dir) =>
      isAbsolute(dir) &&
      names.some((name) => {
        try {
          const file = join(dir, name);
          accessSync(file, constants.X_OK);
          return statSync(file).isFile();
        } catch {
          return false;
        }
      })
  );
}

async function sshAgent(socket: string | undefined) {
  if (!socket) throw new Error('SSH agent unavailable');
  const { createAgent, AgentProtocol } = await import('ssh2');
  const agent = createAgent(socket);
  // Retain the transport so a silent agent cannot outlive this request.
  let stream: Duplex | undefined;
  const protocol = new AgentProtocol(true);
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('SSH agent unavailable'));
      const timeout = setTimeout(fail, 5000);
      timeout.unref();
      protocol.once('close', () => clearTimeout(timeout));
      protocol.on('error', fail);
      if (!agent.getStream) return fail();
      agent.getStream((error, transport) => {
        if (error || !transport || protocol.destroyed) {
          transport?.destroy();
          return fail();
        }
        stream = transport;
        transport.on('error', fail).once('close', fail).once('end', fail);
        protocol.pipe(transport).pipe(protocol);
        protocol.getIdentities((failure, keys) => {
          if (failure || !keys?.length) fail();
          else resolve();
        });
      });
    });
  } finally {
    stream?.destroy();
    protocol.destroy();
  }
  // ssh2 signs via this socket. No private key leaves the agent.
  return Buffer.from(socket);
}

/** Create one registry per service. Lock the vault on shutdown. */
export function createProviders(config: Store, options: Options = {}) {
  const vault = createVault(config);
  const env = options.env ?? process.env;
  const busy = new Set<string>();
  async function native<T>(id: string, action: (entry: NativeEntry) => Promise<T>) {
    try {
      return await action(await (options.native ?? nativeEntry)(id));
    } catch {
      throw new Error('Native credential store unavailable. Check access or unlock it.');
    }
  }
  async function read(provider: Managed, id: string) {
    if (provider === 'vault') return vault.read(id);
    const bytes = await native(id, (entry) => entry.getSecret());
    return bytes === null ? null : Buffer.from(bytes);
  }
  async function change(provider: Managed, owner: string, value: Uint8Array | null) {
    const ref = stagedRef(provider, owner);
    const { id } = ref;
    if (busy.has(id)) throw new Error('Credential busy');
    busy.add(id);
    try {
      const data = await read(provider, id);
      const proof = ownershipProof(provider, owner);
      if (value !== null) {
        if (data !== null) throw new Error('Credential exists');
        const record = Buffer.concat([proof, value]);
        if (provider === 'vault') vault.write(id, record);
        else await native(id, (entry) => entry.setSecret(record));
      } else if (data !== null) {
        if (!data.subarray(0, 32).equals(proof)) throw new Error('Credential ownership mismatch');
        if (provider === 'vault') vault.delete(id);
        else await native(id, (entry) => entry.deleteCredential());
      }
      return ref;
    } finally {
      busy.delete(id);
    }
  }
  async function resolveSecret(ref: SecretRef): Promise<Uint8Array> {
    if (ref.provider === 'vault' || ref.provider === 'native') {
      if (!/^[a-f0-9]{64}$/.test(ref.id)) throw new Error('Invalid credential reference');
      const data = await read(ref.provider, ref.id);
      if (
        !data ||
        data.length < 32 ||
        createHash('sha256').update(data.subarray(0, 32)).digest('hex') !== ref.id
      )
        throw new Error('Credential unavailable');
      return data.subarray(32);
    }
    try {
      const identity = options.lookup?.(ref);
      if (identity && identity.provider === ref.provider) {
        switch (identity.provider) {
          case 'environment':
            if (Object.hasOwn(env, identity.name) && env[identity.name] !== undefined)
              return Buffer.from(env[identity.name]!);
            break;
          case 'azure-cli':
            return await azureAccessToken(identity, identity.adapter);
          case 'ssh-agent':
            return await sshAgent(env.SSH_AUTH_SOCK);
        }
      }
    } catch {
      // Do not surface profile details, agent errors or CLI output.
    }
    throw new Error('Identity unavailable. Check the service environment or sign in.');
  }
  return {
    vault: {
      get unlocked() {
        return vault.unlocked;
      },
      initialize: vault.initialize,
      unlock: vault.unlock,
      lock: vault.lock,
    },
    resolveSecret,
    resolveForConnection(defaultRef: SecretRef, override?: SecretRef) {
      return resolveSecret(override ?? defaultRef);
    },
    stage: (provider: Managed, owner: string, value: Uint8Array) => change(provider, owner, value),
    async remove(provider: Managed, owner: string) {
      await change(provider, owner, null);
    },
    async capabilities() {
      const available = await native('capability', (entry) => entry.getSecret()).then(
        () => true,
        () => false
      );
      return {
        native: available,
        vault: vault.unlocked,
        environment: true,
        'ssh-agent': !!env.SSH_AUTH_SOCK,
        'azure-cli': hasAzureCli(env),
      };
    },
  };
}
