import { purgeRecording } from '../activity/recording.js';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { stagedRef, type ExternalIdentity, type SecretRef } from '../credentials/providers.js';
import { managedSshBind } from '../utils/managed-ssh.js';
import type { Runtime } from '../migration/recovery.js';
import { loadRedaction } from '../policy/disclosure.js';
import { loadProfile } from '../policy/evaluate.js';
import type { DatabaseConfig, DatabaseTypeString } from '../types/index.js';
import {
  ConfigValidationError,
  parseConfiguration,
  usesAzureCliAuth,
  validateDatabaseConfig,
  type FullyParsedConfig,
} from '../utils/config.js';

export interface ConnectionDraft extends Pick<FullyParsedConfig, 'extension' | 'security'> {
  id: string;
  name: string;
  enabled: boolean;
  groupId?: string;
  policyId: string;
  redactionId?: string;
  allowReveal?: boolean;
  sshProfileId?: string;
  credentials: { database?: SecretRef; ssh?: SecretRef };
  config: Omit<
    DatabaseConfig,
    | 'password'
    | 'ssh_agent'
    | 'ssh_password'
    | 'ssh_private_key'
    | 'ssh_passphrase'
    | 'mcp_configurable'
  >;
}
export interface ConnectionRecord extends ConnectionDraft {
  revision: number;
}
export interface Group {
  id: string;
  name: string;
}
export interface BulkOutcome {
  id: string;
  ok: boolean;
  status?: 'failed' | 'rolled-back';
  reason?: string;
}
export type BulkAction = 'enable' | 'disable' | 'test';
interface Hooks {
  /** Synchronously cancel pending decisions and fence old handles before yielding. */
  invalidate(ids: string[]): void;
  test(row: ConnectionRecord): Promise<boolean>;
}
const defaults = parseConfiguration({
  database: { example: { type: 'sqlite', file: ':memory:' } },
});
/** Initialize an offline, disabled read-only entry. */
export function newConnection(type: DatabaseTypeString): ConnectionDraft {
  return {
    id: randomUUID(),
    name: '',
    enabled: false,
    policyId: 'read-only',
    redactionId: 'secrets',
    allowReveal: false,
    credentials: {},
    security: { ...defaults.security },
    extension: { ...defaults.extension },
    config: {
      type,
      select_only: true,
      name_check: true,
      ...(type === 'sqlite' ? {} : { ssl: true, ssl_verify: true }),
    },
  };
}

export const networkFields = [
  'host',
  'port',
  'database',
  'username',
  'ssl',
  'ssl_verify',
  'timeout',
];
export const azureFields = ['authentication', 'azure_tenant_id', 'azure_config_dir'];
export const sshFields = [
  'ssh_host',
  'ssh_port',
  'ssh_username',
  'ssh_local_host',
  'ssh_host_fingerprint',
  'ssh_strict_host_key_checking',
  'local_port',
];
export const commonFields = ['select_only', 'require_readonly_role'];
// Round-trip legacy imports without offering retired name correction as a control.
const storedFields = [...commonFields, 'name_check'];
export const ruleFields = [
  'redaction_enabled',
  'redaction_rules',
  'redaction_log_access',
  'redaction_audit_queries',
  'redaction_case_sensitive',
  'redaction_replacement_text',
];
export const securityFields = Object.keys(defaults.security);
export const limitFields = Object.keys(defaults.extension);
export const boolFields = [
  'ssl',
  'ssl_verify',
  'ssh_strict_host_key_checking',
  ...storedFields,
  ...ruleFields.filter((k) => !['redaction_rules', 'redaction_replacement_text'].includes(k)),
];
export const numberFields = [
  'port',
  'timeout',
  'ssh_port',
  'local_port',
  ...securityFields,
  ...limitFields,
];
/** Fields supported by the selected adapter. */
export function adapterFields(type: string) {
  return type === 'sqlite'
    ? ['file']
    : [...networkFields, ...(type === 'mysql' ? [] : azureFields)];
}
function checkKeys(value: object, allowed: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    throw Error('Unsupported configuration field');
}
/** Reject control characters and pasted credential-bearing values. */
export function checkText(value: string) {
  if (
    typeof value !== 'string' ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|[^@\s]+:[^@\s]+@|-----BEGIN .*PRIVATE KEY|PuTTY-User-Key-File-|(?:password|token|passphrase)\s*=/iu.test(
      value
    )
  )
    throw Error('Invalid text or embedded credentials');
}
function id(value: string) {
  if (typeof value !== 'string' || !/^[-\w]{1,128}$/.test(value))
    throw Error('Invalid reference ID');
  return value;
}
function label(value: string) {
  checkText(value);
  if (!value.trim()) throw Error('Name required');
  return value.normalize('NFKC').trim().toLowerCase();
}

/** The form and the INI importer use the same adapter grammar and defaults. */
export function connectionFields(row: ConnectionDraft): Record<string, string> {
  const { redaction, max_rows: _rows, query_timeout: _timeout, ...db } = row.config;
  checkKeys(db, ['type', ...adapterFields(db.type), ...storedFields, ...sshFields]);
  checkKeys(row.security, securityFields);
  checkKeys(row.extension, limitFields);
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...db, ...row.security, ...row.extension })) {
    if (v === undefined) continue;
    if (
      typeof v !==
      (boolFields.includes(k) ? 'boolean' : numberFields.includes(k) ? 'number' : 'string')
    )
      throw Error('Invalid field type');
    fields[k] = String(v);
  }
  // Legacy parsing represents omitted SSL as false. Azure adapters force encryption.
  if (usesAzureCliAuth(db)) fields.ssl = 'true';
  if (redaction) {
    fields.redaction_enabled = String(redaction.enabled);
    fields.redaction_log_access = String(!!redaction.log_redacted_access);
    fields.redaction_audit_queries = String(!!redaction.audit_redacted_queries);
    fields.redaction_case_sensitive = String(!!redaction.case_sensitive_matching);
    fields.redaction_rules = redaction.rules
      .map((r) =>
        [
          r.pattern_type === 'regex' ? '/' + r.field_pattern + '/' : r.field_pattern,
          r.redaction_type,
          ...(r.replacement_text === undefined ? [] : [r.replacement_text]),
        ].join(':')
      )
      .join(',');
    if (redaction.default_redaction?.replacement_text)
      fields.redaction_replacement_text = redaction.default_redaction.replacement_text;
  }
  return fields;
}
/** Validate form input without resolving secrets or opening sockets. */
export function parseFields(
  fields: Record<string, string>,
  credentials: ConnectionDraft['credentials']
) {
  checkKeys(fields, [
    'type',
    ...adapterFields(fields.type),
    ...storedFields,
    ...sshFields,
    ...ruleFields,
    ...securityFields,
    ...limitFields,
  ]);
  for (const [key, value] of Object.entries(fields)) {
    checkText(value);
    if (boolFields.includes(key) && !['true', 'false'].includes(value))
      throw Error('Invalid ' + key);
    if (
      numberFields.includes(key) &&
      (!/^\d+$/.test(value) ||
        !Number.isSafeInteger(Number(value)) ||
        (!Number(value) && key !== 'local_port'))
    )
      throw Error('Invalid ' + key);
  }
  if (fields.file && fields.file !== ':memory:' && !isAbsolute(fields.file))
    throw Error('Enter an absolute SQLite path');
  if (fields.type === 'sqlite' && credentials.database)
    throw Error('SQLite does not use a database credential');
  if (
    Boolean(fields.ssh_host) !== Boolean(credentials.ssh) ||
    (fields.ssh_host && !fields.ssh_username)
  )
    throw Error('Check SSH host, login and credential');
  if (fields.ssh_host) managedSshBind(fields.ssh_local_host || undefined);
  if (!fields.ssh_host && sshFields.some((k) => fields[k])) throw Error('Missing SSH host');
  if (
    fields.authentication === 'azure-cli' &&
    (fields.ssl_verify === 'false' || fields.ssl === 'false')
  )
    throw Error('Azure requires verified TLS');
  const subset = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, fields[k]]));
  try {
    const parsed = parseConfiguration({
      database: {
        entry: {
          ...fields,
          password: credentials.database ? 'reference' : undefined,
          ssh_password: credentials.ssh ? 'reference' : undefined,
        },
      },
      extension: subset(limitFields),
      security: subset(securityFields),
    });
    const {
      password: _db,
      ssh_password: _ssh,
      ssh_private_key: _privateKey,
      ssh_passphrase: _passphrase,
      mcp_configurable: _obsolete,
      ...config
    } = parsed.databases.entry;
    const error = validateDatabaseConfig(config).errors.find(
      (e) => e.field !== 'password' && !(e.field === 'database' && !config.database)
    );
    if (error) throw new ConfigValidationError('Invalid setting', error.field);
    return { config, extension: parsed.extension, security: parsed.security };
  } catch (e) {
    // eslint-disable-next-line preserve-caught-error -- parser errors may contain sensitive input
    throw Error(
      'Invalid connection setting' +
        (e instanceof ConfigValidationError ? ' (' + e._field + ')' : '')
    );
  }
}
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** Service-side editing and discovery for the current private store. */
export function createConnections(runtime: Runtime, hooks: Hooks) {
  const { stores } = runtime,
    store = stores.config;
  const revision = () => store.get<number>('revision') ?? 0;
  function requireRevision(expected: number) {
    if (revision() !== expected) throw Error('Configuration revision changed. Review again.');
  }
  function get(key: string): ConnectionRecord {
    const row = store.get<ConnectionRecord>('connection:' + id(key));
    if (!row) throw Error('Unknown connection');
    return {
      ...row,
      id: key,
      redactionId: row.redactionId ?? 'secrets',
      allowReveal: row.allowReveal === true,
      policyId: row.policyId ?? (row.config.select_only === false ? 'legacy' : 'read-only'),
    };
  }
  /**
   * Every readable connection. A stored row without its config (a leftover from an
   * interrupted write or import) is left out, so one bad row cannot hide the rest.
   */
  const list = () =>
    store.entries<Partial<ConnectionRecord>>('connection:').flatMap(([key, row]) => {
      if (!row || typeof row.config !== 'object' || row.config === null) return [];
      try {
        return [get(key.slice(11))];
      } catch {
        return [];
      }
    });
  const groups = () =>
    store.entries<Group>('group:').map(([key, row]) => ({ id: key.slice(6), name: row.name }));
  function execution(key: string) {
    const row = get(key);
    if (!row.enabled) throw Error('Connection disabled');
    return row;
  }
  function verifyReference(ref: SecretRef, slot: 'database' | 'ssh') {
    checkKeys(ref, ['id', 'provider']);
    const key = id(ref.id);
    const metadata = store.get<{ slot: string }>('credential:' + key);
    if (metadata && metadata.slot !== slot) throw Error('Incompatible credential reference');
    if (ref.provider === 'vault' || ref.provider === 'native') {
      const owner = store.get<string>('owner:' + key);
      if (!owner || stagedRef(ref.provider, owner).id !== key)
        throw Error('Missing credential reference');
      return undefined;
    } else {
      const identity = store.get<ExternalIdentity>('identity:' + key);
      if (!identity || identity.provider !== ref.provider)
        throw Error('Missing identity reference');
      return identity;
    }
  }
  function validate(row: ConnectionDraft, knownGroups: Group[]) {
    id(row.id);
    label(row.name);
    if (typeof row.enabled !== 'boolean') throw Error('Invalid state');
    if (row.groupId !== undefined && !knownGroups.some((g) => g.id === row.groupId))
      throw Error('Missing group reference');
    loadRedaction(store, row.redactionId);
    if (row.allowReveal !== undefined && typeof row.allowReveal !== 'boolean')
      throw Error('Invalid reveal setting');
    if (row.policyId === 'legacy') {
      if (row.enabled) throw Error('Choose a permission profile before enabling');
    } else loadProfile(store, id(row.policyId));
    if (
      row.sshProfileId !== undefined &&
      (row.config.ssh_host || row.config.type === 'sqlite' || !row.sshProfileId)
    )
      throw Error('Invalid SSH profile reference');
    if (row.sshProfileId) {
      const profile = store.get<{ credential: SecretRef }>('ssh-profile:' + id(row.sshProfileId));
      if (!profile || verifyReference(profile.credential, 'ssh')?.provider === 'azure-cli')
        throw Error('Invalid SSH profile reference');
    }
    checkKeys(row.credentials, ['database', 'ssh']);
    const { database, ssh } = row.credentials;
    if (Object.values(row.credentials).some((ref) => !ref))
      throw Error('Invalid credential reference');
    const identity = database && verifyReference(database, 'database');
    if (
      (ssh && verifyReference(ssh, 'ssh')?.provider === 'azure-cli') ||
      identity?.provider === 'ssh-agent'
    )
      throw Error('Incompatible credential reference');
    const settings = parseFields(connectionFields(row), row.credentials);
    const { config } = settings;
    if (
      !isDeepStrictEqual(copy({ rules: config.redaction }), copy({ rules: row.config.redaction }))
    )
      throw Error('Invalid redaction settings');
    if (
      usesAzureCliAuth(config) !== (identity?.provider === 'azure-cli') ||
      (identity?.provider === 'azure-cli' &&
        (identity.adapter !== (config.type === 'mssql' ? 'sqlserver' : 'postgresql') ||
          identity.azure_tenant_id !== config.azure_tenant_id ||
          identity.azure_config_dir !== config.azure_config_dir))
    )
      throw Error('Check Azure identity reference');
    if (row.enabled && config.require_readonly_role && !config.select_only)
      throw Error('A required read-only role needs SELECT only');
    if (row.policyId === 'read-only' && config.select_only === false)
      throw Error('Read-only profile requires SELECT only');
    return copy({
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      groupId: row.groupId,
      policyId: row.policyId,
      redactionId: row.redactionId ?? 'secrets',
      allowReveal: row.allowReveal === true,
      sshProfileId: row.sshProfileId,
      credentials: row.credentials,
      ...settings,
    });
  }
  function publish(
    rows: ConnectionDraft[],
    expected: number,
    added: Group[] = [],
    mode: 'save' | 'restore' = 'save'
  ) {
    const next = expected + 1;
    stores.transaction(() => {
      requireRevision(expected);
      const known = groups();
      for (const group of added) {
        if (known.some((g) => g.id === id(group.id) || label(g.name) === label(group.name)))
          throw Error('Group conflict');
        label(group.name);
        known.push(group);
        store.set('group:' + id(group.id), { name: group.name });
      }
      const changed = new Set(rows.map((r) => r.id));
      const existing = list();
      if (
        changed.size !== rows.length ||
        (mode === 'restore' && existing.some((r) => changed.has(r.id)))
      )
        throw Error('Connection conflict');
      const names = new Set(existing.filter((r) => !changed.has(r.id)).map((r) => label(r.name)));
      for (const input of rows) {
        const row = validate(input, known);
        if (names.has(label(row.name))) throw Error('Connection name conflict');
        names.add(label(row.name));
        store.set('connection:' + row.id, { ...row, revision: next });
      }
      purgeRecording(
        stores,
        rows.map((r) => r.id)
      );
      store.set('revision', next);
    });
    if (rows.length) hooks.invalidate(rows.map((r) => r.id));
    return next;
  }
  async function saveConnection(draft: ConnectionDraft, expectedRevision: number): Promise<number> {
    return publish([draft], expectedRevision);
  }
  function createGroup(name: string, expected: number) {
    const groupId = randomUUID();
    publish([], expected, [{ id: groupId, name }]);
    return groupId;
  }
  function duplicate(key: string): ConnectionDraft {
    const { revision: _revision, ...row } = get(key);
    return {
      ...row,
      id: randomUUID(),
      name: row.name + ' copy',
      enabled: false,
      allowReveal: false,
      credentials: {},
      sshProfileId: undefined,
    };
  }
  function reviewGroup(groupId: string | undefined, action: BulkAction) {
    if (!['enable', 'disable', 'test'].includes(action)) throw Error('Invalid group action');
    const rows = list().filter((r) => r.groupId === groupId);
    return {
      groupId,
      action,
      ids: rows.map((r) => r.id),
      revision: revision(),
      members: rows.map(({ id, name, policyId, redactionId, allowReveal, enabled }) => ({
        id,
        name,
        policyId,
        redactionId,
        allowReveal,
        enabled,
      })),
    };
  }
  async function bulk(
    review: ReturnType<typeof reviewGroup>,
    signal?: AbortSignal
  ): Promise<BulkOutcome[]> {
    const current = reviewGroup(review.groupId, review.action);
    if (!current.ids.length || !isDeepStrictEqual(copy(current), copy(review)))
      throw Error('Review affected connections again');
    const rows = current.ids.map(get);
    if (current.action === 'test') {
      const results = [];
      for (const row of rows) {
        signal?.throwIfAborted();
        let ok = false;
        try {
          requireRevision(current.revision);
          ok = await hooks.test(row);
        } catch {
          /* Never expose driver errors. */
        }
        results.push({ id: row.id, ok });
      }
      return results;
    }
    return changeEnabled(rows, current.action === 'enable', current.revision);
  }
  function changeEnabled(
    rows: ConnectionRecord[],
    enabled: boolean,
    expected: number
  ): BulkOutcome[] {
    // No names change here. Revocation must work even with legacy names or missing references.
    const failures = new Map<string, string>();
    const rollback = new Error('Group change rolled back');
    try {
      stores.transaction(() => {
        requireRevision(expected);
        const known = enabled ? groups() : [];
        const next = expected + 1;
        for (const row of rows) {
          let updated: ConnectionDraft = { ...row, enabled: false };
          if (enabled) {
            try {
              updated = validate({ ...row, enabled: true }, known);
            } catch {
              failures.set(
                row.id,
                row.policyId === 'legacy'
                  ? 'Choose a permission profile before enabling'
                  : 'Check connection settings and references'
              );
              continue;
            }
          }
          try {
            store.set('connection:' + row.id, { ...updated, revision: next });
          } catch {
            failures.set(row.id, 'Unable to store change');
            throw rollback;
          }
        }
        if (failures.size) throw rollback;
        purgeRecording(
          stores,
          rows.map((r) => r.id)
        );
        store.set('revision', next);
      });
    } catch (error) {
      if (error !== rollback) throw error;
      return rows.map(({ id }) =>
        failures.has(id)
          ? { id, ok: false, status: 'failed', reason: failures.get(id) }
          : { id, ok: false, status: 'rolled-back' }
      );
    }
    hooks.invalidate(rows.map((r) => r.id));
    return rows.map(({ id }) => ({ id, ok: true }));
  }
  return {
    get,
    list,
    groups,
    revision,
    execution,
    discover: () => list().filter((r) => r.enabled),
    createGroup,
    saveConnection,
    duplicate,
    setEnabled(key: string, enabled: boolean, expected: number) {
      const [result] = changeEnabled([get(key)], enabled, expected);
      if (!result.ok) throw Error(result.reason);
    },
    reviewGroup,
    bulk,
    restore: (rows: ConnectionDraft[], added: Group[], expected: number) =>
      publish(
        rows.map((r) => ({ ...r, enabled: false, allowReveal: false })),
        expected,
        added,
        'restore'
      ),
    sanitized: (row: ConnectionDraft, added: Group[] = []) =>
      validate(row, [...groups(), ...added]),
  };
}
export type Connections = ReturnType<typeof createConnections>;
