import { tokenize, type Adapter } from '../policy/objects.js';

/** Statement keywords the pane may show. Anything else reads as OTHER. */
const operations = new Set([
  'SELECT',
  'WITH',
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'UPSERT',
  'REPLACE',
  'CREATE',
  'ALTER',
  'DROP',
  'TRUNCATE',
  'GRANT',
  'REVOKE',
  'EXPLAIN',
  'DESCRIBE',
  'SHOW',
  'PRAGMA',
  'CALL',
  'EXEC',
  'EXECUTE',
  'VALUES',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'SET',
  'USE',
  'ANALYZE',
  'VACUUM',
]);
/** Keywords after which a table name follows. */
const sources = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE', 'TABLE']);
const name = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const MAX_TABLES = 8;

function unquote(token: string) {
  return /^["`[]/.test(token) ? token.slice(1, -1) : token;
}

/**
 * What a statement does and which tables it names, for the pane's activity
 * rows. Only a keyword from a fixed list and plain identifiers come out: no
 * literal, parameter, comment or expression text, even when parsing fails.
 */
export function queryShape(sql: string, adapter: Adapter): { operation: string; tables: string[] } {
  const first = /^\s*([a-zA-Z]+)/.exec(sql)?.[1]?.toUpperCase() ?? '';
  const operation = operations.has(first) ? first : 'OTHER';
  let tokens: string[];
  try {
    tokens = tokenize(sql, adapter);
  } catch {
    return { operation, tables: [] };
  }
  // A common table expression is a name the statement defines, not a table.
  const defined = new Set<string>();
  for (let i = 0; i + 2 < tokens.length; i++)
    if (tokens[i + 1].toUpperCase() === 'AS' && tokens[i + 2] === '(')
      defined.add(unquote(tokens[i]).toLowerCase());
  const tables: string[] = [];
  for (let i = 0; i < tokens.length && tables.length < MAX_TABLES; i++) {
    if (!sources.has(tokens[i].toUpperCase())) continue;
    // FROM a, b lists several sources; a parenthesis starts a subquery instead.
    for (let at = i + 1; at < tokens.length && tables.length < MAX_TABLES;) {
      const parts = [unquote(tokens[at])];
      let next = at + 1;
      while (tokens[next] === '.' && next + 1 < tokens.length) {
        parts.push(unquote(tokens[next + 1]));
        next += 2;
      }
      if (!parts.every((part) => name.test(part))) break;
      const table = parts.join('.');
      if (!defined.has(table.toLowerCase()) && !tables.includes(table)) tables.push(table);
      // Skip an alias, then continue only through a comma-separated source list.
      if (tokens[next] && tokens[next].toUpperCase() === 'AS') next++;
      if (tokens[next] && name.test(tokens[next]) && !sources.has(tokens[next].toUpperCase()))
        next++;
      if (tokens[next] !== ',' || tokens[i].toUpperCase() !== 'FROM') break;
      at = next + 1;
    }
  }
  return { operation, tables };
}
