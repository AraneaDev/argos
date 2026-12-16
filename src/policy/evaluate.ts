import { SecurityManager } from '../classes/SecurityManager.js';
import type { ConnectionRecord } from '../management/connections.js';
import type { Store } from '../storage/stores.js';
import {
  Cursor,
  hasRestrictions,
  tokenize,
  validObjects,
  verifiedRead,
  type Adapter,
  type ObjectMetadata,
  type ObjectRules,
} from './objects.js';

export const operations = [
  'read',
  'discovery',
  'insert',
  'update',
  'delete',
  'create',
  'alter',
  'drop',
  'truncate',
] as const;
export type Operation = (typeof operations)[number];
export type Decision = 'allow' | 'approve' | 'deny';
export interface PermissionProfile {
  readonly id: string;
  readonly name: string;
  readonly revision: number;
  readonly rules: Readonly<Record<Operation, Decision>>;
  readonly objects: ObjectRules;
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}
const objects: ObjectRules = {
  schemas: { allow: [], exclude: [] },
  tables: { allow: [], exclude: [] },
  columns: { allow: [], exclude: [] },
};
const rules: PermissionProfile['rules'] = {
  read: 'allow',
  discovery: 'allow',
  insert: 'deny',
  update: 'deny',
  delete: 'deny',
  create: 'deny',
  alter: 'deny',
  drop: 'deny',
  truncate: 'deny',
};
const developer: PermissionProfile['rules'] = {
  ...rules,
  insert: 'allow',
  update: 'allow',
  delete: 'approve',
  create: 'approve',
  alter: 'approve',
};
export const builtins: readonly PermissionProfile[] = freeze([
  { id: 'read-only', name: 'Read-only', revision: 0, objects, rules },
  { id: 'developer', name: 'Developer', revision: 0, objects, rules: developer },
  {
    id: 'unrestricted',
    name: 'Unrestricted',
    revision: 0,
    objects,
    rules: {
      ...developer,
      delete: 'allow',
      create: 'allow',
      alter: 'allow',
      drop: 'allow',
      truncate: 'allow',
    },
  },
] as PermissionProfile[]);
/** Validate stored profiles and offline proposals before using their decisions. */
export function validProfile(profile: PermissionProfile) {
  return (
    !!profile &&
    typeof profile.id === 'string' &&
    /^[-\w]{1,128}$/.test(profile.id) &&
    typeof profile.name === 'string' &&
    !!profile.name.trim() &&
    profile.name.length <= 100 &&
    Number.isSafeInteger(profile.revision) &&
    profile.revision >= 0 &&
    operations.every((op) => ['allow', 'approve', 'deny'].includes(profile.rules?.[op])) &&
    validObjects(profile.objects)
  );
}
/** Resolve a service-owned reference. A missing custom profile grants nothing. */
export function loadProfile(store: Store, id: string): PermissionProfile {
  const fixed = builtins.find((p) => p.id === id);
  if (fixed) return fixed;
  const profile = store.get<PermissionProfile>('policy:' + id);
  if (!profile || profile.id !== id || !profile.revision || !validProfile(profile))
    throw Error('Missing or invalid permission profile');
  return profile;
}

export type Parameter = string | number | boolean | null;
interface Statement {
  readonly sql: string;
  readonly parameters?: readonly Parameter[];
}
export interface QueryInput {
  readonly session: string;
  readonly client: string;
  readonly path: 'query' | 'batch' | 'editor' | 'analysis' | 'discovery';
  readonly statements: readonly Statement[];
  readonly options?: Readonly<Record<string, Parameter>>;
}
export interface QueryRequest extends QueryInput {
  readonly statements: readonly Required<Statement>[];
  readonly options: Readonly<Record<string, Parameter>>;
  readonly target: Readonly<
    Pick<ConnectionRecord, 'id' | 'name' | 'revision' | 'enabled' | 'policyId'> & {
      adapter: Adapter;
      selectOnly: boolean;
      requireReadonlyRole: boolean;
      security: Readonly<ConnectionRecord['security']>;
      extension: Readonly<ConnectionRecord['extension']>;
    }
  >;
  readonly profile: PermissionProfile;
  readonly metadata?: ObjectMetadata;
}
function parameter(p: Parameter) {
  return p === null || typeof p === 'string' || typeof p === 'boolean' || Number.isFinite(p);
}

/** Service only. Bind to a real connection and authenticated transport. Never accept a serialized QueryRequest from a caller. */
export function queryRequest(
  row: ConnectionRecord,
  profile: PermissionProfile,
  input: QueryInput,
  metadata?: ObjectMetadata
): QueryRequest {
  const { id, name, revision, enabled, policyId, security, extension, config } = row;
  const adapter =
    config.type === 'postgres' ? 'postgresql' : config.type === 'sqlserver' ? 'mssql' : config.type;
  const { session, client, path, options = {} } = input;
  if (
    !session ||
    typeof session !== 'string' ||
    typeof client !== 'string' ||
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    !Object.values(options).every(parameter)
  )
    throw Error('Invalid request');
  const statements = input.statements.map(({ sql, parameters = [] }) => {
    if (
      typeof sql !== 'string' ||
      !Array.isArray(parameters) ||
      !Array.from(parameters).every(parameter)
    )
      throw Error('Invalid statement');
    return { sql, parameters };
  });
  return freeze(
    structuredClone({
      session,
      client,
      path,
      statements,
      options,
      metadata,
      profile,
      target: {
        id,
        name,
        revision,
        enabled,
        policyId,
        security,
        extension,
        adapter,
        selectOnly: config.select_only !== false,
        requireReadonlyRole: !!config.require_readonly_role,
      },
    })
  );
}

// The existing SELECT-only guard is mandatory. Restrict additional routines to
// familiar built-ins and reject qualified calls, opaque SQL and state changes.
const expressions = new Set(
  'COUNT SUM AVG MIN MAX CAST CONVERT COALESCE NULLIF ISNULL IFNULL ABS ROUND FLOOR CEIL CEILING LENGTH CHAR_LENGTH LEN LOWER UPPER TRIM LTRIM RTRIM CONCAT SUBSTRING SUBSTR DATE DATETIME STRFTIME NOW CURRENT_DATE CURRENT_TIMESTAMP ROW_NUMBER RANK DENSE_RANK LAG LEAD FIRST_VALUE LAST_VALUE'.split(
    ' '
  )
);
const grouping = new Set(
  'SELECT AS IN WHERE AND OR NOT EXISTS ON OVER BY HAVING WHEN THEN ELSE FROM JOIN DISTINCT'.split(
    ' '
  )
);
function ordinaryRead(tokens: string[]) {
  if (!['SELECT', 'WITH'].includes(tokens[0].toUpperCase())) return false;
  let depth = 0;
  let selected = false;
  for (let i = 0; i < tokens.length; i++) {
    const word = tokens[i].toUpperCase();
    if (word === 'SELECT' && depth === 0) {
      // SQL Server can start another statement without a semicolon.
      const offset = /^(ALL|DISTINCT)$/i.test(tokens[i - 1]) ? 2 : 1;
      if (selected && !/^(?:UNION|INTERSECT|EXCEPT)$/i.test(tokens[i - offset])) return false;
      if (!tokens[i + 1]) return false;
      selected = true;
    }
    if (word === '(') depth++;
    if (word === ')' && --depth < 0) return false;
    if (
      /^(?:NEXT|LOCK|UNLOCK|GO|BEGIN|TRANSACTION|COMMIT|ROLLBACK|SAVE|SAVEPOINT|ENDPOINT|RAISERROR|THROW|PRINT|RETURN|OPEN|CLOSE|DEALLOCATE|ENABLE|DISABLE|SHUTDOWN|PREPARE|ANALYZE|OPTIMIZE|RENAME|BULK|USE|GRANT|REVOKE)$/.test(
        word
      )
    )
      return false;
    if (
      tokens[i + 1] === '(' &&
      /^[A-Z_"`[]/.test(word) &&
      (tokens[i - 1] === '.' || (!expressions.has(word) && !grouping.has(word)))
    )
      return false;
  }
  return selected && depth === 0;
}

// A small complete write grammar keeps a second operation (including SQL Server
// batches without a semicolon) from inheriting the first operation's grant.
function writeOperation(tokens: string[], adapter: Adapter): Operation {
  const c = new Cursor(tokens, adapter);
  function table() {
    c.identifier();
    if (c.take('.')) c.identifier();
  }
  function value() {
    if (!c.literal()) throw Error('Expected scalar');
  }
  function column() {
    c.identifier();
    if (
      !c.take(
        'TEXT',
        'INTEGER',
        'INT',
        'BIGINT',
        'REAL',
        'DATE',
        'TIMESTAMP',
        'BOOLEAN',
        'BIT',
        'BLOB',
        'FLOAT',
        'VARCHAR',
        'NVARCHAR',
        'DECIMAL',
        'NUMERIC'
      )
    )
      throw Error('Unsupported column');
    if (c.take('(')) {
      do {
        if (!/^\d+$/.test(c.next)) throw Error('Expected size');
        c.index++;
      } while (c.take(','));
      c.expect(')');
    }
    if (c.take('NOT')) c.expect('NULL');
    if (c.take('PRIMARY')) c.expect('KEY');
  }
  let operation: Operation;
  if (c.take('INSERT')) {
    operation = 'insert';
    c.expect('INTO');
    table();
    if (c.take('(')) {
      do {
        c.identifier();
      } while (c.take(','));
      c.expect(')');
    }
    c.expect('VALUES');
    do {
      c.expect('(');
      do {
        value();
      } while (c.take(','));
      c.expect(')');
    } while (c.take(','));
  } else if (c.take('UPDATE', 'DELETE')) {
    operation = tokens[0].toUpperCase() === 'UPDATE' ? 'update' : 'delete';
    if (operation === 'delete') c.expect('FROM');
    table();
    if (operation === 'update') {
      c.expect('SET');
      do {
        c.identifier();
        c.expect('=');
        if (!c.literal()) c.identifier();
        if (c.take('+', '-', '*', '/')) value();
      } while (c.take(','));
    }
    if (c.take('WHERE')) {
      do {
        c.identifier();
        c.comparison();
        value();
      } while (c.take('AND', 'OR'));
    }
  } else if (c.take('CREATE', 'ALTER', 'DROP', 'TRUNCATE')) {
    operation = tokens[0].toLowerCase() as Operation;
    if (operation === 'truncate') c.take('TABLE');
    else c.expect('TABLE');
    if (operation === 'drop' && c.take('IF')) c.expect('EXISTS');
    if (operation === 'create' && c.take('IF')) {
      c.expect('NOT');
      c.expect('EXISTS');
    }
    table();
    if (operation === 'create') {
      c.expect('(');
      do {
        column();
      } while (c.take(','));
      c.expect(')');
    } else if (operation === 'alter') {
      c.expect('ADD');
      c.take('COLUMN');
      column();
    }
  } else throw Error('Unsupported operation');
  if (c.next) throw Error('Unsupported operation');
  return operation;
}

// Discovery that requires approval must use the dedicated service operation.
// This covers ordinary direct catalog reads, not arbitrary views or synonyms.
const catalogs: Record<Adapter, RegExp> = {
  sqlite: /^(?:sqlite_|pragma_)/i,
  mysql: /^(?:mysql|information_schema|performance_schema|sys)$/i,
  postgresql: /^(?:pg_|information_schema$)/i,
  mssql: /^(?:sys|information_schema$)/i,
};
function mentionsCatalog(tokens: string[], adapter: Adapter) {
  return tokens.some((token) => {
    const name = /^['"`[]/.test(token) ? token.slice(1, -1) : token;
    return catalogs[adapter].test(name.trim());
  });
}

/** Evaluate the whole immutable batch. A failed parse or missing dependency is always a refusal. */
export function evaluate(request: QueryRequest): Decision {
  try {
    const { target, profile, path, statements, metadata } = request;
    const { adapter, security, extension } = target;
    if (
      !target.enabled ||
      (target.requireReadonlyRole && !target.selectOnly) ||
      !validProfile(profile) ||
      target.policyId !== profile.id ||
      !['postgresql', 'mysql', 'mssql', 'sqlite'].includes(adapter)
    )
      return 'deny';
    if (path === 'discovery') return statements.length ? 'deny' : profile.rules.discovery;
    if (
      !['query', 'editor', 'batch', 'analysis'].includes(path) ||
      !statements.length ||
      statements.length > (path === 'batch' ? extension.max_batch_size : 1)
    )
      return 'deny';
    const restricted = hasRestrictions(profile.objects);
    // Query plans can name indexes and dependencies outside the projection.
    if (restricted && path === 'analysis') return 'deny';
    const guard = new SecurityManager({ security });
    let result: Decision = 'allow';
    for (const { sql, parameters } of statements) {
      if (!guard.validateAnyQuery(sql, adapter).allowed || /\p{Cf}/u.test(sql)) return 'deny';
      const tokens = tokenize(sql, adapter);
      if (profile.rules.discovery !== 'allow' && mentionsCatalog(tokens, adapter)) return 'deny';
      // The streaming MySQL client also treats ?? as an identifier and may
      // substitute inside comments and literals. Only accept plain value slots.
      if (
        adapter === 'mysql' &&
        parameters.length &&
        (sql.includes('??') ||
          sql.split('?').length - 1 !== parameters.length ||
          tokens.filter((t) => t === '?').length !== parameters.length)
      )
        return 'deny';
      let op: Operation;
      if (ordinaryRead(tokens)) {
        if (!guard.validateSelectOnlyQuery(sql, adapter).allowed) return 'deny';
        if (
          restricted &&
          (!metadata ||
            metadata.targetId !== target.id ||
            metadata.revision !== target.revision ||
            metadata.adapter !== adapter ||
            !Number.isFinite(metadata.expiresAt) ||
            metadata.expiresAt <= Date.now() ||
            !verifiedRead(tokens, profile.objects, metadata))
        )
          return 'deny';
        op = 'read';
      } else {
        if (restricted || target.selectOnly || path === 'editor' || path === 'analysis')
          return 'deny';
        op = writeOperation(tokens, adapter);
      }
      const decision = profile.rules[op];
      if (decision === 'deny') return 'deny';
      if (decision === 'approve') result = 'approve';
    }
    return result;
  } catch {
    return 'deny';
  }
}
