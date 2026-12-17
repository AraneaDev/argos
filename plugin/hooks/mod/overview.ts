import type { ScreenItem, Screen } from '../shared/model'
import type { DetailLine, Tile } from '../shared/frame'

/** The pane overview as the helper prints it. See src/service/overview.ts. */
export type Overview =
  | { strict: true }
  | {
      strict: false
      queries: { key: string; at: number; connection: string; connectionId?: string; client: string; operation: string; tables: string[]; status: 'ok' | 'failed'; rowCount: number; elapsedMs: number; cached: boolean; truncated: boolean; pinned: boolean }[]
      connections: { id: string; name: string; lastAt: number | null; total: number; errors: number; schema: { tables: number; views: number; refreshedAt: number; stale: boolean } | null }[]
      audit: { key: string; at: string; action: string; decision: string; connection?: string }[]
    }
export type OverviewScreen = 'queries' | 'results' | 'pins' | 'activity' | 'schema' | 'audit'
export const OVERVIEW_SCREENS: readonly OverviewScreen[] = ['queries', 'results', 'pins', 'activity', 'schema', 'audit']

const two = (n: number) => String(n).padStart(2, '0')
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** Local time, with the date only when it is not today. */
export function when(at: number, now: number) {
  const d = new Date(at)
  const time = two(d.getHours()) + ':' + two(d.getMinutes())
  return new Date(now).toDateString() === d.toDateString() ? time : months[d.getMonth()] + ' ' + d.getDate() + ' ' + time
}
const plural = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's')
const statement = (q: { operation: string; tables: string[] }) => [q.operation, q.tables.join(', ')].filter(Boolean).join(' ')

/** Rows for the private tabs. Strict mode gives every tab an empty list. */
export function overviewItems(o: Overview, now: number): Record<OverviewScreen, ScreenItem[]> {
  if (o.strict) return { queries: [], results: [], pins: [], activity: [], schema: [], audit: [] }
  const queries = o.queries.map((q): ScreenItem => ({
    id: q.key,
    name: when(q.at, now) + ' ' + q.connection,
    summary: statement(q) + (q.status === 'failed' ? ' · failed' : ''),
    details: [
      new Date(q.at).toISOString(),
      plural(q.rowCount, 'row') + ' · ' + q.elapsedMs + ' ms · ' + q.status,
      'Client ' + q.client,
      ...(q.tables.length ? ['Tables ' + q.tables.join(', ')] : []),
      ...(q.cached ? ['Cached'] : []),
      ...(q.truncated ? ['Truncated'] : []),
      ...(q.pinned ? ['Pinned'] : []),
    ],
  }))
  const activity = o.connections.map((c): ScreenItem => ({
    id: c.id,
    name: c.name,
    summary: c.lastAt === null ? 'not used yet' : 'last used ' + when(c.lastAt, now),
    details: [
      plural(c.total, 'query').replace('querys', 'queries') + ' · ' + c.errors + ' failed',
      ...o.queries.filter(q => q.connection === c.name).slice(0, 5).map(q => when(q.at, now) + ' ' + statement(q)),
    ],
  }))
  const schema = o.connections.map((c): ScreenItem => ({
    id: c.id,
    name: c.name,
    summary: c.schema ? plural(c.schema.tables, 'table') + ' · ' + plural(c.schema.views, 'view') + (c.schema.stale ? ' · stale' : '') : 'no snapshot',
    details: c.schema ? ['Refreshed ' + when(c.schema.refreshedAt, now)] : ['Open the schema explorer locally to take one.'],
  }))
  const audit = o.audit.map((e): ScreenItem => ({
    id: e.key,
    name: when(Date.parse(e.at), now) + ' ' + e.action,
    summary: e.decision + (e.connection ? ' · ' + e.connection : ''),
    details: [e.at],
  }))
  return { queries, results: queries, pins: queries.filter((_, i) => o.queries[i]!.pinned), activity, schema, audit }
}

export const overviewScreen = (screen: Screen): screen is OverviewScreen => (OVERVIEW_SCREENS as readonly string[]).includes(screen)

/** One detail reply as the helper prints it. See src/service/detail.ts. */
export type Detail =
  | { strict: true }
  | { kind: 'query'; sql: string | null; columns: string[]; rows: string[][]; rowCount: number; latest: boolean; transformed: string[] }
  | {
      kind: 'schema'
      refreshedAt: number
      stale: boolean
      tables: { schema: string; name: string; kind: 'table' | 'view'; columns: number }[]
      table?: { schema: string; name: string; columns: { name: string; type: string; nullable: boolean; key: 'PK' | 'FK' | '' }[]; out: { from: string; to: string }[]; in: { from: string; to: string }[] }
    }

const count = (n: number) => n.toLocaleString('en-US').replace(/,/g, ' ')

/** Stat tiles for the private tabs, from the overview. Strict mode shows none. */
export function overviewTiles(o: Overview, now: number): Partial<Record<Screen, Tile[]>> {
  if (o.strict) return {}
  const failed = o.queries.filter(q => q.status === 'failed').length
  const pinned = o.queries.filter(q => q.pinned).length
  const today = o.queries.filter(q => new Date(q.at).toDateString() === new Date(now).toDateString()).length
  const used = o.connections.filter(c => c.lastAt !== null).length
  const average = o.queries.length ? Math.round(o.queries.reduce((n, q) => n + q.elapsedMs, 0) / o.queries.length) : 0
  const queryTiles: Tile[] = [
    { value: count(o.queries.length), label: 'queries · ' + today + ' today' },
    { value: count(pinned), label: 'pinned', ...(pinned ? { tone: 'warn' as const } : {}) },
    { value: count(failed), label: 'failed', tone: failed ? 'bad' : 'good' },
    { value: count(average) + ' ms', label: 'average time' },
    { value: count(o.connections.length), label: 'connections' },
  ]
  const total = o.connections.reduce((n, c) => n + c.total, 0)
  const errors = o.connections.reduce((n, c) => n + c.errors, 0)
  const last = Math.max(0, ...o.connections.map(c => c.lastAt ?? 0))
  const denied = o.audit.filter(e => /deni|block|reject|fail/i.test(e.decision)).length
  return {
    queries: queryTiles,
    results: queryTiles,
    pins: queryTiles,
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
      { value: count(new Set(o.audit.map(e => e.connection).filter(Boolean)).size), label: 'connections' },
    ],
  }
}

const NUMBER = /^-?\d+(\.\d+)?$/

/**
 * A query's details: the full statement, what it did, and for Claude's newest
 * query its rows. Older queries say how to see their rows again.
 */
export function queryLines(q: Extract<Overview, { strict: false }>['queries'][number], d: Extract<Detail, { kind: 'query' }> | null, now: number): DetailLine[] {
  const statement = d?.sql ?? null
  const lines: DetailLine[] = statement
    ? statement.split(/\r?\n/).map(value => ({ value: value || ' ', role: 'plain' as const }))
    : [{ value: [q.operation, q.tables.join(', ')].filter(Boolean).join(' '), role: 'plain' }]
  lines.push({ value: ' ', role: 'plain' })
  const meta = [q.client === 'MCP' ? 'claude' : q.client.toLowerCase(), q.connection, plural(q.rowCount, 'row'), q.elapsedMs + ' ms', when(q.at, now)]
  if (q.cached) meta.push('cached')
  if (q.truncated) meta.push('truncated')
  lines.push({ value: meta.join(' · '), role: 'muted' })
  if (q.status === 'failed') lines.push({ value: 'Failed', role: 'warning' })
  if (d && d.sql === null && q.client === 'MCP') lines.push({ value: 'The recording level of this connection keeps metadata only. Set it to SQL or Full in Manage to see statements here.', role: 'muted' })
  if (d?.latest && d.columns.length) {
    lines.push({ value: 'Result', section: { icon: '◇', right: '1–' + d.rows.length + ' of ' + count(d.rowCount) } })
    lines.push({ value: '', grid: { columns: d.columns, rows: d.rows, numeric: d.columns.map((_, i) => d.rows.length > 0 && d.rows.every(r => NUMBER.test(r[i] ?? ''))) } })
    if (d.transformed.length) lines.push({ value: 'Redacted: ' + d.transformed.join(', '), role: 'muted' })
  } else if (d && !d.latest && q.status === 'ok' && q.rowCount > 0) {
    lines.push({ value: 'Result', section: { icon: '◇', right: plural(q.rowCount, 'row') } })
    lines.push({ value: 'Rows are shown for the newest query only. Ask Claude to run this one again to see them.', role: 'muted' })
  }
  return lines
}

/** The schema tab's rows: the tables and views of one connection's snapshot. */
export function schemaItems(d: Extract<Detail, { kind: 'schema' }>): ScreenItem[] {
  return d.tables.map(t => ({ id: t.schema + '.' + t.name, name: t.name, summary: t.kind === 'view' ? 'view' : plural(t.columns, 'column') }))
}

/** Tiles for one connection's schema. */
export function schemaTiles(name: string, d: Extract<Detail, { kind: 'schema' }>, now: number): Tile[] {
  const views = d.tables.filter(t => t.kind === 'view').length
  return [
    { value: name, label: 'connection', tone: 'good' },
    { value: count(d.tables.length - views), label: 'tables' },
    { value: count(views), label: 'views' },
    { value: count(d.tables.reduce((n, t) => n + t.columns, 0)), label: 'columns' },
    { value: when(d.refreshedAt, now), label: d.stale ? 'snapshot · stale' : 'snapshot', ...(d.stale ? { tone: 'warn' as const } : {}) },
  ]
}

/** One table: its columns with keys, types and nullability, then its relations. */
export function tableLines(d: Extract<Detail, { kind: 'schema' }>): DetailLine[] {
  const t = d.table
  if (!t) return [{ value: 'Table not in the snapshot', role: 'muted' }]
  return [
    { value: t.name + ' · columns', section: { icon: '≡', right: plural(t.columns.length, 'column') } },
    { value: '', grid: { columns: ['key', 'column', 'type', 'null'], rows: t.columns.map(c => [c.key, c.name, c.type, c.nullable ? '' : 'not null']) } },
    { value: 'Relations', section: { icon: '⇄', right: t.in.length + ' in · ' + t.out.length + ' out' } },
    ...(t.out.length || t.in.length
      ? [...t.out.map(x => ({ value: 'out  ' + x.from + ' → ' + x.to, role: 'plain' as const })), ...t.in.map(x => ({ value: 'in   ' + x.from + ' → ' + x.to, role: 'plain' as const }))]
      : [{ value: 'No foreign keys', role: 'muted' as const }]),
  ]
}
