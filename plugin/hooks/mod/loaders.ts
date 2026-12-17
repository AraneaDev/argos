import type { Port } from './port'
import { PANE } from './state'
import { reduce } from '../shared/reduce'
import { LOCKED, NOT_INSTALLED, readChanges, readDetail, readOverview } from './cli'
import { overviewItems, overviewScreen, overviewTiles, queryLines, schemaItems, schemaTiles, tableLines, type Overview } from './overview'
import type { Timer } from 'claude-code'

// A generation covers exactly one open pane. A slow helper from a previous
// generation cannot overwrite a reopened pane or restart its timer.
let generation = 0
let pollTimer: Timer | null = null
let cursor: { serviceId: string; sequence: number } | null = null
// The overview is fetched only while a private tab is open: at once on arrival, then every few polls.
const OVERVIEW_EVERY = 5
let overview: { screen: string; polls: number } | null = null
// The latest overview, for the details of its queries, and what the details were last fetched for.
let lastOverview: Extract<Overview, { strict: false }> | null = null
let detailFor: string | null = null
let schemaFor: { connection: string; polls: number } | null = null

export function stopPolling() {
  generation++
  pollTimer?.cancel()
  pollTimer = null
  cursor = null
  overview = null
  lastOverview = null
  detailFor = null
  schemaFor = null
}

const QUERY_SCREENS = new Set(['queries', 'results', 'pins'])

/**
 * The details of the selected query or table, and the Schema tab's tables, fetched when the
 * selection changes. A failure leaves the plain details in place and is tried again next time.
 */
export async function refreshDetail(io: Port): Promise<void> {
  const gen = generation
  const v = await io.state.managed.read()
  if (generation !== gen || v.locked || v.strict) return
  if (QUERY_SCREENS.has(v.screen)) {
    const q = lastOverview?.queries.find(row => row.key === v.selectedId)
    if (!q || !q.connectionId) return
    // The newest query's rows can change while it stays selected: refetch it with each overview.
    const want = 'query:' + q.key + ':' + (lastOverview?.queries[0]?.key === q.key ? lastOverview.queries.length : 0)
    if (detailFor === want && v.detail?.id === q.key) return
    detailFor = want
    const reply = await readDetail(io, { kind: 'query', connection: q.connectionId, key: q.key }).catch(() => null)
    if (generation !== gen) return
    const lines = queryLines(q, reply && 'kind' in reply && reply.kind === 'query' ? reply : null, Date.now())
    await io.state.managed.update(cur => (generation !== gen ? cur : { ...cur, detail: { id: q.key, lines } }))
    return
  }
  if (v.screen !== 'schema' || !lastOverview) return
  const connections = lastOverview.connections
  const current = connections.find(c => c.id === v.schemaConnection) ?? connections.find(c => c.schema) ?? connections[0]
  if (!current) return
  if (schemaFor?.connection !== current.id || ++schemaFor.polls >= OVERVIEW_EVERY) {
    schemaFor = { connection: current.id, polls: 0 }
    const reply = await readDetail(io, { kind: 'schema', connection: current.id }).catch(() => null)
    if (generation !== gen) return
    const schema = reply && 'kind' in reply && reply.kind === 'schema' ? reply : null
    await io.state.managed.update(cur => {
      if (generation !== gen) return cur
      const next = reduce({ ...cur, schemaConnection: current.id }, { type: 'refresh', screen: 'schema', items: schema ? schemaItems(schema) : [] })
      return { ...next, tiles: { ...next.tiles, schema: schema ? schemaTiles(current.name, schema, Date.now()) : [] } }
    })
  }
  const after = await io.state.managed.read()
  if (generation !== gen || after.screen !== 'schema' || !after.selectedId) return
  const want = 'table:' + current.id + ':' + after.selectedId
  if (detailFor === want && after.detail?.id === after.selectedId) return
  detailFor = want
  const dot = after.selectedId.indexOf('.')
  const reply = await readDetail(io, { kind: 'schema', connection: current.id, schema: after.selectedId.slice(0, dot), table: after.selectedId.slice(dot + 1) }).catch(() => null)
  if (generation !== gen || !reply || !('kind' in reply) || reply.kind !== 'schema') return
  const id = after.selectedId
  await io.state.managed.update(cur => (generation !== gen ? cur : { ...cur, detail: { id, lines: tableLines(reply) } }))
}

export async function refreshOverview(io: Port): Promise<void> {
  const gen = generation
  const { screen } = await io.state.managed.read()
  if (generation !== gen) return
  if (!overviewScreen(screen)) return void (overview = null)
  if (overview?.screen === screen && ++overview.polls < OVERVIEW_EVERY) return
  overview = { screen, polls: 0 }
  let reply: Awaited<ReturnType<typeof readOverview>>
  try {
    reply = await readOverview(io)
  } catch (error) {
    if (generation !== gen) return
    // Say what failed on the tab itself, and try again on the next poll.
    overview = null
    const reason = error instanceof Error && error.message === NOT_INSTALLED ? 'Argos is not installed for this pane' : error instanceof Error && error.message === 'Unavailable' ? 'the Argos service did not answer. Restart it if it predates this plugin.' : 'the Argos service sent data the pane does not understand'
    await io.state.managed.update(v => (generation !== gen ? v : { ...v, overviewError: reason }))
    return
  }
  if (generation !== gen) return
  const now = Date.now()
  const items = overviewItems(reply, now)
  const tiles = overviewTiles(reply, now)
  lastOverview = reply.strict ? null : reply
  await io.state.managed.update(v => {
    if (generation !== gen) return v
    let next: typeof v = { ...v, strict: reply.strict, overviewError: undefined, tiles: { ...tiles, ...(v.tiles?.schema ? { schema: v.tiles.schema } : {}) } }
    // The Schema tab lists the tables of one connection, fetched with its details.
    for (const [name, rows] of Object.entries(items)) if (name !== 'schema' || reply.strict) next = reduce(next, { type: 'refresh', screen: name as keyof typeof items, items: rows })
    return next
  })
}

async function stillOpen(io: Port, gen: number) {
  const panes = await io.ui.panes()
  if (generation !== gen) return false
  if (panes.some((pane: { id: string }) => pane.id === PANE)) return true
  stopPolling()
  return false
}

export async function refreshView(io: Port, since: number): Promise<void> {
  const gen = generation
  if (!(await stillOpen(io, gen))) return
  const owner = cursor?.sequence === since ? cursor.serviceId : null
  const { serviceId, sequence, pendingCount, pending, items } = await readChanges(io, owner, since)
  if (!(await stillOpen(io, gen))) return
  const previous = await io.state.managed.read()
  if (generation !== gen) return
  const old = previous.items.approvals
  const arrived = pending.some(item => !old?.some(row => row.id === item.id))
  if (items !== null || previous.pendingCount !== pendingCount || arrived || old?.length !== pending.length) {
    const fresh = cursor === null && sequence === 0 && items?.length === 0 && !pendingCount
    await io.state.managed.update(v => generation !== gen ? v : reduce(
      items === null ? v : reduce(fresh && !v.launcher ? { ...v, launcher: { at: 0 } } : v, { type: 'refresh', screen: 'connections', items }),
      { type: 'refresh', screen: 'approvals', items: pending, pendingCount },
    ))
  }
  if (generation !== gen) return
  cursor = { serviceId, sequence }
  if (arrived || pendingCount > previous.pendingCount) {
    await Promise.resolve(io.ui.toast('Argos approval pending. Ctrl+X Tab to focus the pane.')).catch(() => undefined)
    if (generation === gen && !previous.launcher?.editing) await io.ui.focus({ requestId: PANE, key: arrived ? 'key:v' : 'pending' }).catch(() => undefined)
  }
}

export function startPolling(io: Port) {
  stopPolling()
  const gen = generation
  let unavailable = false
  const tick = async () => {
    if (gen !== generation) return
    try {
      await refreshView(io, cursor?.sequence ?? 0)
      unavailable = false
      if ((await io.state.managed.read()).locked) await io.state.managed.update(v => (gen === generation ? { ...v, locked: false } : v))
      // refreshOverview reports its own failures on the tab. Nothing here may stop the poll.
      await refreshOverview(io).catch(() => undefined)
      await refreshDetail(io).catch(() => undefined)
    } catch (error) {
      if (gen !== generation) return
      cursor = null
      if (error instanceof Error && error.message === LOCKED) {
        // Locked is a state, not an outage: say it on every tab and keep polling for the unlock.
        await io.state.managed.update(v => (gen === generation ? { ...v, items: {}, alerts: [], pendingCount: 0, locked: true } : v)).catch(() => undefined)
        unavailable = false
        if (gen === generation) pollTimer = io.clock.after(1000, () => void tick().catch(() => undefined))
        return
      }
      if (!unavailable) {
        unavailable = true
        await io.state.managed.update(v => gen === generation ? { ...v, items: {}, alerts: [], pendingCount: 0 } : v).catch(() => undefined)
        if (gen === generation) await Promise.resolve(io.ui.toast('Argos service unavailable')).catch(() => undefined)
      }
    }
    if (gen === generation) pollTimer = io.clock.after(1000, () => void tick().catch(() => undefined))
  }
  pollTimer = io.clock.after(0, () => void tick().catch(() => undefined))
}
