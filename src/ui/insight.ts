import type { DetailLine, Tile } from './frame.js';
import { reduce } from './reduce.js';
import type { Screen, ScreenItem, ViewState } from './model.js';

/**
 * What the pane and the terminal show of the agent's work: the same data from the
 * same service requests (`pane.overview`, `pane.detail`), drawn by the same code.
 * See src/service/overview.ts and src/service/detail.ts for the shapes.
 */
export type Overview =
  | { strict: true }
  | {
      strict: false;
      queries: {
        key: string;
        at: number;
        connection: string;
        connectionId?: string;
        client: string;
        operation: string;
        tables: string[];
        status: 'ok' | 'failed';
        rowCount: number;
        elapsedMs: number;
        cached: boolean;
        truncated: boolean;
      }[];
      connections: {
        id: string;
        name: string;
        lastAt: number | null;
        total: number;
        errors: number;
        schema: { tables: number; views: number; refreshedAt: number; stale: boolean } | null;
      }[];
      audit: { key: string; at: string; action: string; decision: string; connection?: string }[];
    };
export type Detail =
  | { strict: true }
  | {
      kind: 'query';
      sql: string | null;
      columns: string[];
      rows: string[][];
      rowCount: number;
      latest: boolean;
      transformed: string[];
    }
  | {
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
    };
export type DetailRequest =
  | { kind: 'query'; connection: string; key: string }
  | { kind: 'schema'; connection: string; schema?: string; table?: string };
type Query = Extract<Overview, { strict: false }>['queries'][number];
type QueryDetail = Extract<Detail, { kind: 'query' }>;
type SchemaDetail = Extract<Detail, { kind: 'schema' }>;

export type OverviewScreen = 'queries' | 'activity' | 'schema' | 'audit';
export const OVERVIEW_SCREENS: readonly OverviewScreen[] = [
  'queries',
  'activity',
  'schema',
  'audit',
];
export const overviewScreen = (screen: Screen): screen is OverviewScreen =>
  (OVERVIEW_SCREENS as readonly string[]).includes(screen);

const two = (n: number) => String(n).padStart(2, '0');
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Local time, with the date only when it is not today. */
export function when(at: number, now: number) {
  const d = new Date(at);
  const time = two(d.getHours()) + ':' + two(d.getMinutes());
  return new Date(now).toDateString() === d.toDateString()
    ? time
    : months[d.getMonth()] + ' ' + d.getDate() + ' ' + time;
}
const plural = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's');
const writes = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'MERGE']);
const rowsOf = (q: { operation: string; status: string; rowCount: number }) =>
  plural(q.rowCount, 'row') + (q.status === 'ok' && writes.has(q.operation) ? ' changed' : '');
const statement = (q: { operation: string; tables: string[] }) =>
  [q.operation, q.tables.join(', ')].filter(Boolean).join(' ');
const count = (n: number) => n.toLocaleString('en-US').replace(/,/g, ' ');

/** Rows for the insight tabs. Strict mode gives every tab an empty list. */
export function overviewItems(o: Overview, now: number): Record<OverviewScreen, ScreenItem[]> {
  if (o.strict) return { queries: [], activity: [], schema: [], audit: [] };
  const queries = o.queries.map((q): ScreenItem => ({
    id: q.key,
    name: when(q.at, now) + ' ' + q.connection,
    summary: statement(q) + (q.status === 'failed' ? ' · failed' : ''),
    details: [
      new Date(q.at).toISOString(),
      rowsOf(q) + ' · ' + q.elapsedMs + ' ms · ' + q.status,
      'Client ' + q.client,
      ...(q.tables.length ? ['Tables ' + q.tables.join(', ')] : []),
      ...(q.cached ? ['Cached'] : []),
      ...(q.truncated ? ['Truncated'] : []),
    ],
  }));
  const activity = o.connections.map((c): ScreenItem => ({
    id: c.id,
    name: c.name,
    summary: c.lastAt === null ? 'not used yet' : 'last used ' + when(c.lastAt, now),
    details: [
      plural(c.total, 'query').replace('querys', 'queries') + ' · ' + c.errors + ' failed',
      ...o.queries
        .filter((q) => q.connection === c.name)
        .slice(0, 5)
        .map((q) => when(q.at, now) + ' ' + statement(q)),
    ],
  }));
  const schema = o.connections.map((c): ScreenItem => ({
    id: c.id,
    name: c.name,
    summary: c.schema
      ? plural(c.schema.tables, 'table') +
        ' · ' +
        plural(c.schema.views, 'view') +
        (c.schema.stale ? ' · stale' : '')
      : 'no snapshot',
    details: c.schema ? ['Refreshed ' + when(c.schema.refreshedAt, now)] : [],
  }));
  const audit = o.audit.map((e): ScreenItem => ({
    id: e.key,
    name: when(Date.parse(e.at), now) + ' ' + e.action,
    summary: e.decision + (e.connection ? ' · ' + e.connection : ''),
    details: [e.at],
  }));
  return { queries, activity, schema, audit };
}

/** Stat tiles for the insight tabs, from the overview. Strict mode shows none. */
export function overviewTiles(o: Overview, now: number): Partial<Record<Screen, Tile[]>> {
  if (o.strict) return {};
  const failed = o.queries.filter((q) => q.status === 'failed').length;
  const today = o.queries.filter(
    (q) => new Date(q.at).toDateString() === new Date(now).toDateString()
  ).length;
  const used = o.connections.filter((c) => c.lastAt !== null).length;
  const average = o.queries.length
    ? Math.round(o.queries.reduce((n, q) => n + q.elapsedMs, 0) / o.queries.length)
    : 0;
  const total = o.connections.reduce((n, c) => n + c.total, 0);
  const errors = o.connections.reduce((n, c) => n + c.errors, 0);
  const last = Math.max(0, ...o.connections.map((c) => c.lastAt ?? 0));
  const denied = o.audit.filter((e) => /deni|block|reject|fail/i.test(e.decision)).length;
  return {
    queries: [
      { value: count(o.queries.length), label: 'queries · ' + today + ' today' },
      { value: count(failed), label: 'failed', tone: failed ? 'bad' : 'good' },
      { value: count(average) + ' ms', label: 'average time' },
      { value: count(o.connections.length), label: 'connections' },
    ],
    activity: [
      { value: count(o.connections.length), label: 'connections' },
      { value: count(used), label: 'used' },
      { value: count(total), label: 'queries' },
      { value: count(errors), label: 'failed', tone: errors ? 'bad' : 'good' },
      { value: last ? when(last, now) : '—', label: 'last query' },
    ],
    audit: [
      { value: count(o.audit.length), label: 'recent events' },
      { value: count(denied), label: 'refused', tone: denied ? 'warn' : 'good' },
      {
        value: count(new Set(o.audit.map((e) => e.connection).filter(Boolean)).size),
        label: 'connections',
      },
    ],
  };
}

const NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * A query's details: the full statement, what it did, and for the agent's newest
 * query its rows. Older queries say how to see their rows again.
 */
export function queryLines(q: Query, d: QueryDetail | null, now: number): DetailLine[] {
  const sql = d?.sql ?? null;
  const lines: DetailLine[] = sql
    ? sql.split(/\r?\n/).map((value) => ({ value: value || ' ', role: 'plain' as const }))
    : [{ value: statement(q), role: 'plain' }];
  lines.push({ value: ' ', role: 'plain' });
  const meta = [
    q.client === 'MCP' ? 'claude' : q.client.toLowerCase(),
    q.connection,
    rowsOf(q),
    q.elapsedMs + ' ms',
    when(q.at, now),
  ];
  if (q.cached) meta.push('cached');
  if (q.truncated) meta.push('truncated');
  lines.push({ value: meta.join(' · '), role: 'muted' });
  if (q.status === 'failed') lines.push({ value: 'Failed', role: 'warning' });
  if (d && d.sql === null)
    lines.push({
      value:
        'The recording level of this connection keeps metadata only. Set it to SQL or Full in Manage to see statements here.',
      role: 'muted',
    });
  if (d?.latest && d.columns.length) {
    lines.push({
      value: 'Result',
      section: { icon: '◇', total: count(d.rowCount) },
    });
    lines.push({
      value: '',
      grid: {
        columns: d.columns,
        rows: d.rows,
        numeric: d.columns.map(
          (_, i) => d.rows.length > 0 && d.rows.every((r) => NUMBER.test(r[i] ?? ''))
        ),
      },
    });
    if (d.transformed.length)
      lines.push({ value: 'Redacted: ' + d.transformed.join(', '), role: 'muted' });
  } else if (d && !d.latest && q.status === 'ok' && q.rowCount > 0 && !writes.has(q.operation)) {
    lines.push({ value: 'Result', section: { icon: '◇', right: plural(q.rowCount, 'row') } });
    lines.push({
      value:
        'Rows are shown for the newest query only. Ask Claude to run this one again to see them.',
      role: 'muted',
    });
  }
  return lines;
}

/** The schema tab's rows: the tables and views of one connection's snapshot. */
export function schemaItems(d: SchemaDetail): ScreenItem[] {
  return d.tables.map((t) => ({
    id: t.schema + '.' + t.name,
    name: t.name,
    summary: t.kind === 'view' ? 'view' : plural(t.columns, 'column'),
  }));
}

/** Tiles for one connection's schema. */
export function schemaTiles(name: string, d: SchemaDetail, now: number): Tile[] {
  const views = d.tables.filter((t) => t.kind === 'view').length;
  return [
    { value: name, label: 'connection', tone: 'good' },
    { value: count(d.tables.length - views), label: 'tables' },
    { value: count(views), label: 'views' },
    { value: count(d.tables.reduce((n, t) => n + t.columns, 0)), label: 'columns' },
    {
      value: when(d.refreshedAt, now),
      label: d.stale ? 'snapshot · stale' : 'snapshot',
      ...(d.stale ? { tone: 'warn' as const } : {}),
    },
  ];
}

/** One table: its columns with keys, types and nullability, then its relations. */
export function tableLines(d: SchemaDetail): DetailLine[] {
  const t = d.table;
  if (!t) return [{ value: 'Table not in the snapshot', role: 'muted' }];
  return [
    {
      value: t.name + ' · columns',
      section: { icon: '≡', right: plural(t.columns.length, 'column') },
    },
    {
      value: '',
      grid: {
        columns: ['key', 'column', 'type', 'null'],
        rows: t.columns.map((c) => [c.key, c.name, c.type, c.nullable ? '' : 'not null']),
      },
    },
    {
      value: 'Relations',
      section: { icon: '⇄', right: t.in.length + ' in · ' + t.out.length + ' out' },
    },
    ...(t.out.length || t.in.length
      ? [
          ...t.out.map((x) => ({ value: 'out  ' + x.from + ' → ' + x.to, role: 'plain' as const })),
          ...t.in.map((x) => ({ value: 'in   ' + x.from + ' → ' + x.to, role: 'plain' as const })),
        ]
      : [{ value: 'No foreign keys', role: 'muted' as const }]),
  ];
}

/** Where the loader reads its data: the pane through its helper, the terminal over the socket. */
export interface InsightSource {
  overview(): Promise<Overview>;
  detail(request: DetailRequest): Promise<Detail | null>;
  /** What to say on the tab when the overview fails. */
  failure(error: unknown): string;
}
/** The view the loader keeps up to date. */
export interface InsightView {
  read(): ViewState | Promise<ViewState>;
  update(change: (v: ViewState) => ViewState): void | Promise<void>;
}
/** The overview is fetched at once on arrival at a tab, then every few polls. */
export const OVERVIEW_EVERY = 5;

/**
 * Keeps the insight tabs filled: the overview while one of them is open, the
 * details of the selected query or table, and the Schema tab's tables. A failed
 * detail leaves the plain details in place and is tried again next time.
 */
export function insightLoader(source: InsightSource, view: InsightView) {
  let generation = 0;
  let overview: { screen: string; polls: number } | null = null;
  let lastOverview: Extract<Overview, { strict: false }> | null = null;
  let detailFor: string | null = null;
  let schemaFor: { connection: string; polls: number } | null = null;
  const detail = (request: DetailRequest) => source.detail(request).catch(() => null);

  async function refreshOverview() {
    const gen = generation;
    const { screen } = await view.read();
    if (generation !== gen) return;
    if (!overviewScreen(screen)) return void (overview = null);
    if (overview?.screen === screen && ++overview.polls < OVERVIEW_EVERY) return;
    overview = { screen, polls: 0 };
    let reply: Overview;
    try {
      reply = await source.overview();
    } catch (error) {
      if (generation !== gen) return;
      // Say what failed on the tab itself, and try again on the next poll.
      overview = null;
      const reason = source.failure(error);
      await view.update((v) => (generation !== gen ? v : { ...v, overviewError: reason }));
      return;
    }
    if (generation !== gen) return;
    const now = Date.now();
    const items = overviewItems(reply, now);
    const tiles = overviewTiles(reply, now);
    lastOverview = reply.strict ? null : reply;
    await view.update((v) => {
      if (generation !== gen) return v;
      let next: ViewState = {
        ...v,
        strict: reply.strict,
        overviewError: undefined,
        tiles: { ...tiles, ...(v.tiles?.schema ? { schema: v.tiles.schema } : {}) },
      };
      // The Schema tab lists the tables of one connection, fetched with its details.
      for (const [name, rows] of Object.entries(items))
        if (name !== 'schema' || reply.strict)
          next = reduce(next, { type: 'refresh', screen: name as OverviewScreen, items: rows });
      return next;
    });
  }

  async function refreshDetail() {
    const gen = generation;
    const v = await view.read();
    if (generation !== gen || v.locked || v.strict) return;
    if (v.screen === 'queries') {
      const q = lastOverview?.queries.find((row) => row.key === v.selectedId);
      if (!q || !q.connectionId) return;
      // The newest query's rows can change while it stays selected: refetch it with each overview.
      const newest = lastOverview?.queries[0]?.key === q.key;
      const want = 'query:' + q.key + ':' + (newest ? lastOverview!.queries.length : 0);
      if (detailFor === want && v.detail?.id === q.key) return;
      detailFor = want;
      const reply = await detail({ kind: 'query', connection: q.connectionId, key: q.key });
      if (generation !== gen) return;
      const lines = queryLines(
        q,
        reply && 'kind' in reply && reply.kind === 'query' ? reply : null,
        Date.now()
      );
      await view.update((cur) =>
        generation !== gen ? cur : { ...cur, detail: { id: q.key, lines } }
      );
      return;
    }
    if (v.screen !== 'schema' || !lastOverview) return;
    const connections = lastOverview.connections;
    const current =
      connections.find((c) => c.id === v.schemaConnection) ??
      connections.find((c) => c.schema) ??
      connections[0];
    if (!current) return;
    if (schemaFor?.connection !== current.id || ++schemaFor.polls >= OVERVIEW_EVERY) {
      schemaFor = { connection: current.id, polls: 0 };
      const reply = await detail({ kind: 'schema', connection: current.id });
      if (generation !== gen) return;
      const schema = reply && 'kind' in reply && reply.kind === 'schema' ? reply : null;
      await view.update((cur) => {
        if (generation !== gen) return cur;
        const next = reduce(
          { ...cur, schemaConnection: current.id },
          { type: 'refresh', screen: 'schema', items: schema ? schemaItems(schema) : [] }
        );
        return {
          ...next,
          tiles: {
            ...next.tiles,
            schema: schema ? schemaTiles(current.name, schema, Date.now()) : [],
          },
        };
      });
    }
    const after = await view.read();
    if (generation !== gen || after.screen !== 'schema' || !after.selectedId) return;
    const want = 'table:' + current.id + ':' + after.selectedId;
    if (detailFor === want && after.detail?.id === after.selectedId) return;
    detailFor = want;
    const id = after.selectedId;
    const dot = id.indexOf('.');
    const reply = await detail({
      kind: 'schema',
      connection: current.id,
      schema: id.slice(0, dot),
      table: id.slice(dot + 1),
    });
    if (generation !== gen || !reply || !('kind' in reply) || reply.kind !== 'schema') return;
    await view.update((cur) =>
      generation !== gen ? cur : { ...cur, detail: { id, lines: tableLines(reply) } }
    );
  }

  return {
    /** Forget everything fetched; a reply still in flight is dropped. */
    reset() {
      generation++;
      overview = null;
      lastOverview = null;
      detailFor = null;
      schemaFor = null;
    },
    /** One poll: the overview when due, then the details of the selection. */
    async poll() {
      await refreshOverview().catch(() => undefined);
      await refreshDetail().catch(() => undefined);
    },
    refreshOverview,
    refreshDetail,
  };
}

/** The next connection on the Schema tab, in the order of the connections row. */
export function nextSchemaConnection(v: ViewState): string | undefined {
  const ids = (v.items.connections ?? []).map((c) => c.id);
  if (ids.length < 2) return undefined;
  return ids[(ids.indexOf(v.schemaConnection ?? ids[0]!) + 1) % ids.length];
}
