export type Adapter = 'postgresql' | 'mysql' | 'mssql' | 'sqlite';
interface Patterns {
  readonly allow: readonly string[];
  readonly exclude: readonly string[];
}
export type ObjectRules = Readonly<Record<'schemas' | 'tables' | 'columns', Patterns>>;
export interface TableMetadata {
  readonly schema: string;
  readonly name: string;
  /** Only report table for verified ordinary base tables with complete column metadata. */
  readonly kind: 'table' | 'view' | 'unknown';
  readonly columns: readonly string[];
}
export interface ObjectMetadata {
  readonly targetId: string;
  readonly revision: number;
  readonly adapter: Adapter;
  /** Omit unless the service verified unqualified resolution on this session. */
  readonly defaultSchema?: string;
  readonly expiresAt: number;
  readonly tables: readonly TableMetadata[];
}
export const levels = ['schemas', 'tables', 'columns'] as const;
/** Keep matching bounded and require nonempty, component-wise patterns. */
export function validObjects(rules: ObjectRules) {
  return levels.every((level, i) =>
    ['allow', 'exclude'].every((key) => {
      const list = rules?.[level]?.[key as keyof Patterns];
      return (
        Array.isArray(list) &&
        list.length <= 100 &&
        list.every(
          (p) =>
            typeof p === 'string' &&
            p.length <= 256 &&
            p.split('.').length <= i + 1 &&
            /^[a-zA-Z0-9_*?]+(?:\.[a-zA-Z0-9_*?]+)*$/.test(p)
        )
      );
    })
  );
}
/** Any allowlist or exclusion switches the whole profile to verified reads. */
export function hasRestrictions(rules: ObjectRules) {
  return levels.some((level) => rules[level].allow.length || rules[level].exclude.length);
}

/** Backtrack only to the last star. Avoid building regular expressions from user patterns. */
export function glob(pattern: string, name: string) {
  let i = 0,
    j = 0,
    star = -1,
    start = 0;
  while (j < name.length) {
    if (pattern[i] === '*') {
      star = i++;
      start = j;
    } else if (pattern[i] === '?' || pattern[i] === name[j]) {
      i++;
      j++;
    } else if (star >= 0) {
      i = star + 1;
      j = ++start;
    } else return false;
  }
  while (pattern[i] === '*') i++;
  return i === pattern.length;
}

const simple = (value: string) =>
  typeof value === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value);
function permitted(adapter: Adapter, patterns: Patterns, ...path: string[]) {
  if (!path.every(simple)) return false;
  function matches(pattern: string, exclude: boolean) {
    const parts = pattern.split('.');
    // MySQL and SQL Server collations can differ per installation. Require exact
    // spelling for grants and also reject ASCII case variants of excluded names.
    const fold = adapter === 'sqlite' || (exclude && adapter !== 'postgresql');
    return parts.every((part, i) => {
      const name = path[path.length - parts.length + i];
      return fold ? glob(part.toLowerCase(), name.toLowerCase()) : glob(part, name);
    });
  }
  return (
    !patterns.exclude.some((p) => matches(p, true)) &&
    (!patterns.allow.length || patterns.allow.some((p) => matches(p, false)))
  );
}

/** Minimal discovery projection. Never spread a driver row or reuse this filtered list to authorize '*'. */
export function filterObjects(
  rules: ObjectRules,
  adapter: Adapter,
  tables: readonly TableMetadata[]
): TableMetadata[] {
  if (!validObjects(rules)) return [];
  const restricted = hasRestrictions(rules);
  return tables.flatMap(({ schema, name, kind, columns }) => {
    if (!restricted) return [{ schema, name, kind, columns: [...columns] }];
    if (
      kind !== 'table' ||
      !permitted(adapter, rules.schemas, schema) ||
      !permitted(adapter, rules.tables, schema, name)
    )
      return [];
    const visible = columns.filter((column) =>
      permitted(adapter, rules.columns, schema, name, column)
    );
    return visible.length ? [{ schema, name, kind, columns: visible }] : [];
  });
}

/** A complete token stream or a refusal. Unsupported dialect syntax is never skipped. */
export function tokenize(sql: string, adapter: Adapter) {
  const tokens: string[] = [];
  const grammar =
    /\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'\\])*'|"(?:""|[^"\\])*"|`(?:``|[^`\\])*`|\[[a-zA-Z_]\w*\]|[a-zA-Z_]\w*|\d+(?:\.\d+)?|\$\d+|@param\d+|<=|>=|<>|!=|::|[.,?()+*%/=<>;-]/iy;
  let index = 0;
  while (index < sql.length) {
    const token = grammar.exec(sql)?.[0];
    if (!token) throw Error('Unsupported syntax');
    index = grammar.lastIndex;
    if (/^\s/.test(token)) continue;
    if (token.startsWith('--')) {
      if (adapter === 'mysql' && !/^--[ \t]/.test(token)) throw Error('Ambiguous comment');
      continue;
    }
    if (token.startsWith('/*')) {
      if (/^(?:\/\*[!+]|\/\*M!)/i.test(token) || token.slice(2).includes('/*'))
        throw Error('Ambiguous comment');
      continue;
    }
    if (token === '/' && sql[index] === '*') throw Error('Unclosed comment');
    if (
      (token.startsWith('[') && adapter !== 'mssql' && adapter !== 'sqlite') ||
      (token.startsWith('`') && adapter !== 'mysql' && adapter !== 'sqlite') ||
      (token.startsWith('"') && adapter === 'mysql')
    )
      throw Error('Ambiguous quote');
    tokens.push(token);
  }
  if (tokens.at(-1) === ';') tokens.pop();
  if (!tokens.length || tokens.includes(';')) throw Error('Expected one statement');
  return tokens;
}

/** Shared cursor for the two small positive SQL grammars. */
export class Cursor {
  constructor(
    readonly tokens: string[],
    readonly adapter: Adapter
  ) {}
  index = 0;
  /** Next unconsumed token, or an empty string at the end. */
  get next() {
    return this.tokens[this.index] ?? '';
  }
  /** Consume a matching keyword or operator. */
  take(...values: string[]) {
    if (!values.includes(this.next.toUpperCase())) return false;
    this.index++;
    return true;
  }
  /** Require the next token in the grammar. */
  expect(value: string) {
    if (!this.take(value)) throw Error('Unexpected token');
  }
  /** Normalize a simple identifier with known comparison semantics. */
  identifier() {
    const token = this.tokens[this.index++] ?? '';
    const quoted = /^["`[]/.test(token);
    const value = quoted ? token.slice(1, -1) : token;
    if (!simple(value) || (this.adapter === 'postgresql' && value.length > 63))
      throw Error('Unsupported identifier');
    return (!quoted && this.adapter === 'postgresql') || this.adapter === 'sqlite'
      ? value.toLowerCase()
      : value;
  }
  /** Boolean-looking names can resolve as columns in a predicate. */
  literal(booleans = true) {
    if (booleans && this.take('TRUE', 'FALSE')) return true;
    if (!/^(?:'|\d|\?|\$\d|@param\d|NULL$)/i.test(this.next)) return false;
    this.index++;
    return true;
  }
  /** Consume a scalar comparison, excluding dialect-specific operators. */
  comparison() {
    if (!this.take('=', '<>', '!=', '<', '>', '<=', '>=', 'LIKE'))
      throw Error('Unsupported comparison');
  }
}

interface Reference {
  owner?: string;
  column: string;
}
function reference(c: Cursor, wildcard = false): Reference {
  const column = () => (wildcard && c.take('*') ? '*' : c.identifier());
  const first = column();
  return first !== '*' && c.take('.') ? { owner: first, column: column() } : { column: first };
}

/**
 * Positive grammar for explicit projections, joins, predicates and ordering.
 * Resolve every reference against the complete adapter snapshot. No expressions,
 * routines, CTEs, subqueries, views or writes have provable lineage here.
 */
export function verifiedRead(tokens: string[], rules: ObjectRules, metadata: ObjectMetadata) {
  const { adapter, tables, defaultSchema } = metadata;
  const c = new Cursor(tokens, adapter);
  c.expect('SELECT');
  c.take('DISTINCT');
  const references: Reference[] = [];
  do {
    references.push(reference(c, true));
    if (c.take('AS')) c.identifier();
  } while (c.take(','));
  c.expect('FROM');
  const fold = (s: string) => (adapter === 'sqlite' ? s.toLowerCase() : s);
  const sources = new Map<string, TableMetadata>();
  function source() {
    const first = c.identifier();
    const [schema, name] = c.take('.')
      ? [first, c.identifier()]
      : [defaultSchema && fold(defaultSchema), first];
    const found = tables.filter((t) => fold(t.schema) === schema && fold(t.name) === name);
    const table = found[0];
    if (
      found.length !== 1 ||
      table.kind !== 'table' ||
      !table.columns.length ||
      !permitted(adapter, rules.schemas, table.schema) ||
      !permitted(adapter, rules.tables, table.schema, table.name)
    )
      throw Error('Unknown source');
    const alias =
      c.take('AS') ||
      (simple(c.next) && !/^(?:INNER|LEFT|JOIN|ON|WHERE|ORDER|LIMIT)$/i.test(c.next))
        ? c.identifier()
        : name;
    if (sources.has(alias)) throw Error('Duplicate source');
    sources.set(alias, table);
  }
  source();
  while (/^(?:INNER|LEFT|JOIN)$/i.test(c.next)) {
    c.take('INNER', 'LEFT');
    c.expect('JOIN');
    source();
    c.expect('ON');
    do {
      references.push(reference(c));
      c.comparison();
      references.push(reference(c));
    } while (c.take('AND'));
  }
  if (c.take('WHERE')) {
    do {
      references.push(reference(c));
      if (c.take('IS')) {
        c.take('NOT');
        c.expect('NULL');
      } else {
        c.comparison();
        if (!c.literal(false)) references.push(reference(c));
      }
    } while (c.take('AND', 'OR'));
  }
  if (c.take('ORDER')) {
    c.expect('BY');
    do {
      references.push(reference(c));
      c.take('ASC', 'DESC');
    } while (c.take(','));
  }
  if (c.take('LIMIT')) {
    if (!/^\d+$/.test(c.next)) return false;
    c.index++;
  }
  if (c.next) return false;
  return references.every(({ owner, column }) => {
    const candidates = [...sources].filter(
      ([alias, t]) =>
        (!owner || alias === owner) && (column === '*' || t.columns.some((n) => fold(n) === column))
    );
    if (!candidates.length || (column !== '*' && candidates.length !== 1)) return false;
    return candidates.every(([, t]) => {
      const names = t.columns.filter((n) => column === '*' || fold(n) === column);
      return (
        (column === '*' || names.length === 1) &&
        names.every((n) => permitted(adapter, rules.columns, t.schema, t.name, n))
      );
    });
  });
}
