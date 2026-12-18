/**
 * The popup for a closed pane: while one of Argos's own tool calls runs, look
 * whether it waits for approval, and open the pane on that request. The pane
 * goes away with the call unless the person started using it.
 */
import { readChanges } from './cli'
import { stopPolling } from './loaders'
import type { Port } from './port'
import { openPane } from './session'
import { INITIAL, mod, PANE } from './state'

/** Argos's tools, under whatever name with `argos` in it the server is registered. */
export const ARGOS_CALL = /^mcp__[\w-]*argos[\w-]*__sql_/i
/** Most calls end before the first look. Each look starts a short-lived helper process. */
const LOOK_MS = 1000

async function look(io: Port) {
  const { popup } = mod
  if ((await io.ui.panes()).some((pane: { id: string }) => pane.id === PANE)) return
  const { pending } = await readChanges(io, null, 0)
  // Once per request: a person who closed the popup has seen it.
  const fresh = pending.filter(item => !popup.seen.has(item.id))
  if (!fresh.length || !popup.calls) return
  for (const { id } of fresh) popup.seen.add(id)
  if ((await openPane(io)) === null) {
    const pane = (await io.ui.panes()).find((pane: { id: string }) => pane.id === PANE)
    if (pane && pane.isPlaced !== false) {
      popup.open = true
      return
    }
    // Too narrow for a pane nobody asked for. Closed again, `/argos` opens it instead of hiding it.
    stopPolling()
    await io.ui.close({ id: PANE })
  }
  await io.ui.toast('Argos needs your approval. Type /argos to review it.')
}

function next(io: Port) {
  const { popup } = mod
  popup.timer = io.clock.after(LOOK_MS, () => {
    popup.timer = null
    // Locked, stopped or not installed: the call itself says so.
    void look(io).catch(() => undefined).then(() => {
      if (mod.popup === popup && popup.calls && !popup.timer) next(io)
    })
  })
}

/** Watch one call. The answer ends the watch and takes an unused popup away. */
export function watchCall(io: Port): () => Promise<void> {
  const { popup } = mod
  popup.calls++
  if (popup.calls === 1) next(io)
  return async () => {
    if (--popup.calls) return
    popup.timer?.cancel()
    popup.timer = null
    if (!popup.open) return
    popup.open = false
    const view = await io.state.managed.read()
    if (view.screen !== INITIAL.managed.screen || view.focus !== INITIAL.managed.focus) return
    stopPolling()
    await io.ui.close({ id: PANE })
  }
}
