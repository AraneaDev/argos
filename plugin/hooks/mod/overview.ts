import type { ScreenItem, Screen } from '../shared/model'

/** The pane overview as the helper prints it. See src/service/overview.ts. */
export type Overview =
  | { strict: true }
  | {
      strict: false
      queries: { key: string; at: number; connection: string; client: string; operation: string; tables: string[]; status: 'ok' | 'failed'; rowCount: number; elapsedMs: number; cached: boolean; truncated: boolean; pinned: boolean }[]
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
