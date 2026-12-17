import type { createDiagnostics } from '../management/diagnostics.js';
import { loadProfile } from '../policy/evaluate.js';
import type { Stores } from '../storage/stores.js';
import { strictPane } from './overview.js';

/** One recorded query as the pane shows it: the statement and the first page of its stored result. */
export interface PaneQueryDetail {
  kind: 'query';
  sql: string | null;
  columns: string[];
  rows: string[][];
  rowCount: number;
  /** Whether this is Claude's newest query: only that one carries rows. */
  latest: boolean;
  /** Values the redaction rules changed, by column label. */
  transformed: string[];
}
/** The tables of a connection's schema snapshot, or one table's columns and relations. */
export interface PaneSchemaDetail {
  kind: 'schema';
  refreshedAt: number;
  stale: boolean;
  tables: { schema: string; name: string; kind: 'table' | 'view'; columns: number }[];
  table?: {
    schema: string;
    name: string;
    columns: { name: string; type: string; nullable: boolean; key: 'PK' | 'FK' | '' }[];
    out: { from: string; to: string }[];
    in: { from: string; to: string }[];
  };
}
export type PaneDetail = { strict: true } | PaneQueryDetail | PaneSchemaDetail | null;
export type PaneDetailRequest =
  | { kind: 'query'; connection: string; key: string }
  | { kind: 'schema'; connection: string; schema?: string; table?: string };

/** Up to 50 rows of up to 64 columns, each value at most 200 characters, all as text. */
const MAX_ROWS = 50;
const MAX_COLUMNS = 64;
const MAX_CELL = 200;
function text(value: unknown): string {
  const s =
    value === null || value === undefined
      ? 'NULL'
      : typeof value === 'string'
        ? value
        : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
          ? String(value)
          : (JSON.stringify(value) ?? '');
  return s.length > MAX_CELL ? s.slice(0, MAX_CELL - 1) + '…' : s;
}

const safe = (value: unknown, max = 256) =>
  typeof value === 'string' && value.length > 0 && value.length <= max;

/** Validate a request from the socket. Anything else is refused as a whole. */
export function detailRequest(input: unknown): PaneDetailRequest | null {
  if (!input || typeof input !== 'object') return null;
  const r = input as Record<string, unknown>;
  if (r.kind === 'query' && safe(r.connection) && safe(r.key) && Object.keys(r).length === 3)
    return { kind: 'query', connection: r.connection as string, key: r.key as string };
  if (r.kind === 'schema' && safe(r.connection)) {
    const keys = Object.keys(r).filter((k) => k !== 'kind' && k !== 'connection');
    if (keys.some((k) => k !== 'schema' && k !== 'table')) return null;
    if (
      r.table !== undefined &&
      (!safe(r.table) || (r.schema !== undefined && typeof r.schema !== 'string'))
    )
      return null;
    return {
      kind: 'schema',
      connection: r.connection as string,
      ...(r.table !== undefined
        ? { table: r.table as string, schema: (r.schema as string) ?? '' }
        : {}),
    };
  }
  return null;
}

/**
 * What the pane may show of one query or one schema. Claude can read the pane,
 * so this is what Claude could already read: the statement and stored result
 * of a query Claude ran, after redaction, and the schema the connection's
 * policy shows. A query run in the local Editor stays local, and the
 * recording level still decides what was kept at all.
 */
export function paneDetail(
  stores: Stores,
  service: ReturnType<typeof createDiagnostics>,
  request: PaneDetailRequest
): PaneDetail {
  if (strictPane(stores)) return { strict: true };
  const { recording, schemas, connections } = service;
  const row = connections.list().find((c) => c.id === request.connection && c.enabled);
  if (!row) return null;
  if (request.kind === 'query') {
    const target = { id: row.id, revision: connections.execution(row.id).revision };
    let page: ReturnType<typeof recording.page>;
    try {
      page = recording.page(target, request.key, 'history', 0);
    } catch {
      return null;
    }
    if (page.client !== 'MCP')
      return {
        kind: 'query',
        sql: null,
        columns: [],
        rows: [],
        rowCount: page.rowCount,
        latest: false,
        transformed: [],
      };
    // Rows only for Claude's newest query, held in memory; every other query shows its statement.
    const latest = recording.latestResult(target, request.key);
    const records = (latest?.rows ?? []).slice(0, MAX_ROWS);
    const columns: string[] = [];
    for (const r of records)
      for (const k of Object.keys(r))
        if (!columns.includes(k) && columns.length < MAX_COLUMNS) columns.push(k);
    return {
      kind: 'query',
      sql: page.sql ?? null,
      columns,
      rows: records.map((r) => columns.map((c) => text(r[c]))),
      rowCount: page.rowCount,
      latest: latest !== null,
      transformed: (latest?.transformed ?? []).map((t) => t.label),
    };
  }
  let snapshot: ReturnType<typeof schemas.detail>;
  try {
    snapshot = schemas.detail(row.id, loadProfile(stores.config, row.policyId).revision);
  } catch {
    return null;
  }
  if (!snapshot) return null;
  const { structure, refreshedAt, stale } = snapshot;
  const count = (schema: string, table: string) =>
    structure.columnInfo.filter((c) => c.schema === schema && c.table === table).length;
  const tables = structure.tables
    .map((t) => ({
      schema: t.schema,
      name: t.name,
      kind: t.kind === 'view' ? ('view' as const) : ('table' as const),
      columns: count(t.schema, t.name),
    }))
    .sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'table' ? -1 : 1
    );
  const detail: PaneSchemaDetail = { kind: 'schema', refreshedAt, stale, tables };
  if (request.table === undefined) return detail;
  const picked = tables.find(
    (t) => t.name === request.table && (!request.schema || t.schema === request.schema)
  );
  if (!picked) return detail;
  const same = (g: { schema: string; table: string }) =>
    g.schema === picked.schema && g.table === picked.name;
  const primary = new Set(
    structure.keys.filter((k) => k.kind === 'primary' && same(k)).flatMap((k) => k.columns)
  );
  const outgoing = structure.relationships.filter(same);
  const foreign = new Set(outgoing.flatMap((r) => r.columns));
  const pair = (from: string[], table: string, to: string[]) =>
    from.map((c, i) => ({ from: c, to: table + '.' + (to[i] ?? '') }));
  detail.table = {
    schema: picked.schema,
    name: picked.name,
    columns: structure.columnInfo.filter(same).map((c) => ({
      name: c.column,
      type: c.type ?? '',
      nullable: c.nullable,
      key: primary.has(c.column) ? 'PK' : foreign.has(c.column) ? 'FK' : '',
    })),
    out: outgoing.flatMap((r) => pair(r.columns, r.references.table, r.references.columns)),
    in: structure.relationships
      .filter((r) => same(r.references))
      .flatMap((r) =>
        r.references.columns.map((c, i) => ({ from: r.table + '.' + (r.columns[i] ?? ''), to: c }))
      ),
  };
  return detail;
}
