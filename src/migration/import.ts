import { createHash, randomUUID } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { resolve, isAbsolute, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { managedSshBind } from '../utils/managed-ssh.js';
import type { ExternalIdentity, SecretRef } from '../credentials/providers.js';
import { isMapped as mapped, mapping } from './mapping.js';
import { loadConfiguration, usesAzureCliAuth, type FullyParsedConfig } from '../utils/config.js';
import type { DatabaseConfig } from '../types/index.js';
import {
  exclusive,
  reconcile,
  stageCredential,
  type Runtime,
  type Destination,
} from './recovery.js';

interface SharedConnection {
  id: string;
  name: string;
}
interface Candidate extends SharedConnection {
  config: Omit<
    DatabaseConfig,
    | 'password'
    | 'ssh_agent'
    | 'ssh_password'
    | 'ssh_private_key'
    | 'ssh_passphrase'
    | 'mcp_configurable'
  >;
  providers: { database?: Destination | 'azure-cli'; ssh?: Destination };
}
export interface ImportPreview {
  path: string;
  legacyCwd: string;
  history: string;
  mapped: boolean;
  revision: number;
  shared: SharedConnection[];
  connections: Candidate[];
  conflicts: string[];
  unsupported: string[];
  warnings: string[];
  security: FullyParsedConfig['security'];
  extension: FullyParsedConfig['extension'];
  confirmationIds: string[];
}

const databaseFields = new Set([
  'type',
  'file',
  'host',
  'port',
  'username',
  'password',
  'database',
  'authentication',
  'azure_tenant_id',
  'azure_config_dir',
  'ssl',
  'ssl_verify',
  'timeout',
  'max_rows',
  'query_timeout',
  'select_only',
  'name_check',
  'require_readonly_role',
  'ssh_host',
  'ssh_port',
  'ssh_username',
  'ssh_password',
  'ssh_private_key',
  'ssh_passphrase',
  'ssh_local_host',
  'ssh_host_fingerprint',
  'ssh_strict_host_key_checking',
  'local_port',
  'redaction_enabled',
  'redaction_rules',
  'redaction_log_access',
  'redaction_audit_queries',
  'redaction_case_sensitive',
  'redaction_replacement_text',
]);
const normalize = (name: string) => name.normalize('NFKC').trim().toLowerCase();

// ini merges repeated sections and silently ignores some syntax. Reject
// ambiguous input before allowing any mapping, including repeated properties.
function inspect(text: string, parsed: FullyParsedConfig) {
  const conflicts: string[] = [],
    unsupported = new Set<string>(),
    sections = new Set<string>();
  let keys = new Set<string>();
  let section = '';
  for (const line of text.split(/[\r\n]+/)) {
    if (!line.trim() || /^\s*[;#]/.test(line)) continue;
    const heading = /^\[([\w. -]+)\]\s*$/.exec(line);
    if (heading) {
      section = heading[1];
      if (sections.has(normalize(section))) conflicts.push('Repeated section ' + section);
      sections.add(normalize(section));
      keys = new Set();
      if (
        section !== 'extension' &&
        section !== 'security' &&
        !(section.startsWith('database.') && Object.hasOwn(parsed.databases, section.slice(9)))
      )
        unsupported.add(section);
      continue;
    }
    const match = /^\s*([\w-]+)\s*=/.exec(line);
    if (!match) {
      unsupported.add('Unrecognized INI syntax');
      continue;
    }
    const field = match[1];
    if (keys.has(field)) conflicts.push('Repeated option ' + field);
    keys.add(field);
    const supported =
      section === 'extension' || section === 'security'
        ? Object.hasOwn(parsed[section], field)
        : section.startsWith('database.') && databaseFields.has(field);
    if (!supported)
      unsupported.add(section === 'extension' && field === 'debug' ? 'extension.debug' : field);
  }
  return { conflicts, unsupported: [...unsupported] };
}

function snapshot(path: string) {
  try {
    if (!isAbsolute(path) || !statSync(path).isFile() || /[\p{Cc}\p{Cf}]/u.test(path))
      throw new Error();
    const canonical = realpathSync(path);
    if (/[\p{Cc}\p{Cf}]/u.test(canonical)) throw new Error();
    let bytes: Buffer | undefined;
    const parsed = loadConfiguration(canonical, (data) => {
      bytes = data;
    });
    if (!bytes) throw new Error();
    const digest = createHash('sha256').update(bytes).digest('hex');
    return { canonical, digest, parsed, ...inspect(bytes.toString(), parsed) };
  } catch {
    // Legacy validation errors can quote sensitive input.
    throw new Error('Cannot read legacy configuration. Check the explicit path and INI settings.');
  }
}

function separate(db: DatabaseConfig, cwd: string) {
  const {
    password,
    ssh_password,
    ssh_private_key,
    ssh_passphrase,
    mcp_configurable: _retired,
    ...config
  } = db;
  if (config.file && config.file !== ':memory:') config.file = resolve(cwd, config.file);
  // Legacy ssh2 accepts key text as well as file paths. Never prepend a
  // directory to inline key material or guess when a path cannot be verified.
  let privateKey = ssh_private_key;
  let ambiguousKey = false;
  if (
    ssh_private_key &&
    !ssh_private_key.includes('-----BEGIN') &&
    !/^PuTTY-User-Key-File-\d+:/i.test(ssh_private_key.trimStart())
  ) {
    const path = resolve(cwd, ssh_private_key);
    if (existsSync(path)) privateKey = path;
    else ambiguousKey = true;
  }
  const ssh = db.ssh_host
    ? JSON.stringify({ ssh_password, ssh_private_key: privateKey, ssh_passphrase })
    : undefined;
  return { config, password, ssh, ambiguousKey };
}

/**
 * One instance per guided review. Only the latest preview can be accepted.
 * legacyCwd is the original client's working directory for SQLite and SSH.
 * At cutover check isMapped before exposing the whole store to an explicit path.
 */
export function createImporter(runtime: Runtime, destination: Destination, legacyCwd: string) {
  if (!isAbsolute(legacyCwd)) throw new Error('Expected absolute legacy working directory');
  const { stores } = runtime;
  const store = stores.config;
  const isMapped = (path: string) => mapped(store, path);
  const revision = () => store.get<number>('revision') ?? 0;
  const connections = () => store.entries<{ name: string; enabled: boolean }>('connection:');
  const shared = () =>
    connections()
      .filter(([, row]) => row.enabled)
      .map(([key, { name }]) => ({ id: key.slice('connection:'.length), name }))
      .sort((a, b) => a.id.localeCompare(b.id));
  let review: { input: string; digest: string; preview: ImportPreview } | undefined;

  async function previewImport(input: string): Promise<ImportPreview> {
    review = undefined;
    const { canonical, digest, parsed, conflicts, unsupported } = snapshot(input);
    const mapped = store.get(mapping(canonical)) === true;
    const names = new Set(connections().map(([, row]) => normalize(row.name)));
    const candidates: Candidate[] = [];
    if (!mapped)
      for (const [name, db] of Object.entries(parsed.databases)) {
        if (names.has(normalize(name))) conflicts.push('Existing connection ' + name);
        names.add(normalize(name));
        const { config, password, ssh, ambiguousKey } = separate(db, legacyCwd);
        if (config.ssh_host) {
          try {
            managedSshBind(config.ssh_local_host);
          } catch {
            conflicts.push('SSH requires a loopback address for ' + name);
          }
        }
        if (ambiguousKey) conflicts.push('Ambiguous SSH key for ' + name);
        if (
          [config.host, config.ssh_host, config.database, config.file].some(
            (field) => field && (typeof field !== 'string' || /[^@]+:[^@]+@/.test(field))
          )
        )
          throw new Error('Invalid legacy host');
        if (password !== undefined && typeof password !== 'string')
          conflicts.push('Invalid password type');
        candidates.push({
          name,
          id: randomUUID(),
          config,
          providers: {
            database: usesAzureCliAuth(db)
              ? 'azure-cli'
              : password !== undefined
                ? destination
                : undefined,
            ssh: ssh ? destination : undefined,
          },
        });
      }
    const enabled = shared();
    const preview: ImportPreview = {
      path: canonical,
      legacyCwd,
      history: join(dirname(input), '.argos'),
      mapped,
      revision: revision(),
      shared: enabled,
      connections: candidates,
      conflicts,
      unsupported,
      warnings: [
        'All clients share every enabled connection. Imports remain disabled until reviewed.',
        'Plaintext may remain in the original files. Legacy journals and pins stay in place. The old client retains its spool limits (30 days and 200 MiB by default).',
        'To roll back, stop the new service and use the original installation, launch directory and INI.',
        ...(mapped ? ['Already mapped. No changes will be imported.'] : []),
      ],
      security: parsed.security,
      extension: parsed.extension,
      confirmationIds: [
        randomUUID(),
        ...enabled.map((row) => row.id),
        ...candidates.map((row) => row.id),
      ],
    };
    // Keep the source digest private. An exposed hash could verify password guesses.
    review = { input, digest, preview: JSON.parse(JSON.stringify(preview)) };
    return JSON.parse(JSON.stringify(preview));
  }

  async function commitImport(
    preview: ImportPreview,
    confirmedIds: string[],
    signal?: AbortSignal
  ): Promise<void> {
    const accepted = review;
    review = undefined;
    if (
      !accepted ||
      !isDeepStrictEqual(preview, accepted.preview) ||
      !isDeepStrictEqual(confirmedIds, accepted.preview.confirmationIds)
    )
      throw new Error('Review the complete shared set');
    const { preview: p, input, digest } = accepted;
    if (
      p.conflicts.length ||
      p.unsupported.some((field) => field !== 'mcp_configurable' && field !== 'extension.debug')
    )
      throw new Error('Resolve import conflicts and unsupported settings');
    function validate() {
      signal?.throwIfAborted();
      const current = snapshot(input);
      if (
        current.digest !== digest ||
        p.connections.some(
          ({ name }) => separate(current.parsed.databases[name], legacyCwd).ambiguousKey
        ) ||
        current.canonical !== p.path ||
        revision() !== p.revision ||
        !isDeepStrictEqual(p.shared, shared()) ||
        isMapped(input) !== p.mapped
      )
        throw new Error('Import changed. Review again.');
      return current.parsed;
    }
    await exclusive(runtime, async () => {
      await reconcile(runtime);
      const parsed = validate();
      if (p.mapped) return;
      const publish: (() => void)[] = [];
      async function stage(value: string) {
        signal?.throwIfAborted();
        const staged = await stageCredential(runtime, destination, value);
        publish.push(staged.commit);
        return staged.ref;
      }
      try {
        for (const { id, name, config, providers } of p.connections) {
          const { password, ssh, ambiguousKey } = separate(parsed.databases[name], legacyCwd);
          if (config.ssh_host) managedSshBind(config.ssh_local_host);
          if (ambiguousKey) throw new Error('Review SSH key again');
          const credentials: { database?: SecretRef; ssh?: SecretRef } = {};
          if (providers.database === 'azure-cli') {
            const identity: ExternalIdentity = {
              provider: 'azure-cli',
              adapter: config.type === 'mssql' ? 'sqlserver' : 'postgresql',
              azure_tenant_id: config.azure_tenant_id,
              azure_config_dir: config.azure_config_dir,
            };
            const identityId = randomUUID();
            credentials.database = { provider: 'azure-cli', id: identityId };
            publish.push(() => store.set('identity:' + identityId, identity));
          } else if (password !== undefined) credentials.database = await stage(password);
          if (ssh) credentials.ssh = await stage(ssh);
          for (const [slot, ref] of Object.entries(credentials)) {
            publish.push(() =>
              store.set('credential:' + ref.id, { name: name + ' (' + slot + ')', slot, ref })
            );
          }
          publish.push(() =>
            store.set('connection:' + id, {
              name,
              enabled: false,
              revision: p.revision + 1,
              config,
              credentials,
              security: p.security,
              // A connection's own Argos 6 limits win over the file's [extension] defaults.
              extension: {
                ...p.extension,
                max_rows: config.max_rows ?? p.extension.max_rows,
                query_timeout: config.query_timeout ?? p.extension.query_timeout,
              },
            })
          );
        }
        stores.transaction(() => {
          validate();
          for (const write of publish) write();
          store.set(mapping(p.path), true);
          store.set('revision', p.revision + 1);
        });
      } catch (error) {
        await reconcile(runtime);
        throw error;
      }
    });
  }
  return {
    previewImport,
    commitImport,
    isMapped,
    recover: () => exclusive(runtime, () => reconcile(runtime)),
  };
}
