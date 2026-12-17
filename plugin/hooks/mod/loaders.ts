import type { Port } from './port'
import { PANE } from './state'
import { reduce } from '../shared/reduce'
import { readChanges } from './cli'
import type { Timer } from 'claude-code'

// A generation covers exactly one open pane. A slow helper from a previous
// generation cannot overwrite a reopened pane or restart its timer.
let generation = 0
let pollTimer: Timer | null = null
let cursor: { serviceId: string; sequence: number } | null = null

export function stopPolling() {
  generation++
  pollTimer?.cancel()
  pollTimer = null
  cursor = null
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
    } catch {
      if (gen !== generation) return
      cursor = null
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
