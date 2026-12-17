import type { Port } from './port'
import { PANE } from './state'
import { reduce } from '../shared/reduce'
import { insightLoader } from '../shared/insight'
import { LOCKED, NOT_INSTALLED, readChanges, readDetail, readOverview } from './cli'
import type { Timer } from 'claude-code'

// A generation covers exactly one open pane. A slow helper from a previous
// generation cannot overwrite a reopened pane or restart its timer.
let generation = 0
let pollTimer: Timer | null = null
let cursor: { serviceId: string; sequence: number } | null = null
let port: Port | null = null
// The overview and details, fetched and drawn by the same code the terminal uses.
const insight = insightLoader(
  {
    overview: () => readOverview(port!),
    detail: request => readDetail(port!, request),
    failure: error => error instanceof Error && error.message === NOT_INSTALLED ? 'Argos is not installed for this pane' : error instanceof Error && error.message === 'Unavailable' ? 'the Argos service did not answer. Restart it if it predates this plugin.' : 'the Argos service sent data the pane does not understand',
  },
  {
    read: () => port!.state.managed.read(),
    update: async change => {
      await port!.state.managed.update(change)
    },
  },
)

export function stopPolling() {
  generation++
  pollTimer?.cancel()
  pollTimer = null
  cursor = null
  insight.reset()
}

export async function refreshOverview(io: Port): Promise<void> {
  port = io
  await insight.refreshOverview()
}

export async function refreshDetail(io: Port): Promise<void> {
  port = io
  await insight.refreshDetail()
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
      port = io
      await insight.poll()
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
