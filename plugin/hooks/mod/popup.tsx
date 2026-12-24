/**
 * The popup for a closed pane: while one of Argos's own tool calls runs, look
 * whether it waits for approval, and show that request above the prompt. It
 * takes no keys until the person goes there with Ctrl+X Tab, and leaves with
 * the request or the call. With the pane open, the pane shows the request.
 */
import type { Elements, RenderElement, RenderSurface } from 'claude-code'

import { paneRows } from '../lib/roles'
import { popupRows } from '../shared/frame'
import { NO_LOOK } from '../shared/kit/look'
import { expiresIn } from '../shared/model'
import type { Handlers } from './actions'
import { readChanges } from './cli'
import { local } from './management'
import type { Port } from './port'
import { drawRow, inkFor } from './render'
import { openPane } from './session'
import { mod, PANE, type Popup } from './state'

/** Argos's tools, under whatever name with `argos` in it the server is registered. */
export const ARGOS_CALL = /^mcp__[\w-]*argos[\w-]*__sql_/i
/** Most calls end before the first look. Each look starts a short-lived helper process. */
const LOOK_MS = 1000

const paneOpen = async (io: Port) => (await io.ui.panes()).some((pane: { id: string }) => pane.id === PANE)

async function look(io: Port) {
  const { popup } = mod
  // A look that outlives its call, or a reload, shows nothing.
  const show = (value: Popup | null) => io.state.popup.update(() => (popup.calls && mod.popup === popup ? value : null))
  if (await paneOpen(io)) {
    const { items, alerts } = await io.state.managed.read()
    // Put off or opened there is seen: closing the pane does not bring it back.
    for (const { id } of items.approvals ?? []) if (!alerts?.includes(id)) popup.seen.add(id)
    return void (await show(null))
  }
  const { pending } = await readChanges(io, null, 0)
  if (mod.popup !== popup) return
  const [item, ...rest] = pending.filter(row => !popup.seen.has(row.id))
  // `/argos` may have opened the pane during the read.
  if (!item || (await paneOpen(io))) return void (await show(null))
  const { id, name, summary = '', deadline } = item
  await show({ id, name, summary, ...(deadline === undefined ? {} : { deadline }), more: pending.length - 1, now: Date.now() })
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

/** Watch one call. The answer ends the watch and takes the popup away. */
export function watchCall(io: Port): () => Promise<void> {
  const { popup } = mod
  popup.calls++
  if (popup.calls === 1) next(io)
  return async () => {
    if (--popup.calls) return
    popup.timer?.cancel()
    popup.timer = null
    if (mod.popup === popup) await io.state.popup.update(() => null)
  }
}

/** The popup holds the keys until it is gone, and Claude Code gives them to a pane only from an empty prompt. */
function focusPane(io: Port, tries = 5) {
  io.clock.after(100, () => {
    void (async () => {
      const pane = (await io.ui.panes()).find((row: { id: string }) => row.id === PANE)
      if (!pane || pane.isFocused) return
      await io.ui.open({ id: PANE, title: 'Argos', backgroundColor: 'transparent', focus: true })
      if (tries > 1) focusPane(io, tries - 1)
    })().catch(() => undefined)
  })
}

/** What a button does, for the request it was drawn for. */
export async function popupPress(io: Port, id: string, pressed: 'pane' | 'review' | 'deny' | 'later') {
  if (pressed === 'pane') {
    mod.popup.opened = id
    if ((await openPane(io)) === null) focusPane(io)
    return
  }
  if (pressed === 'later') {
    mod.popup.seen.add(id)
    return void (await io.state.popup.update(current => (current?.id === id ? null : current)))
  }
  return local(io, (pressed === 'deny' ? 'approval-deny:' : 'approval:') + id)
}

/** A collapsed band, or a survey in it, hides the popup: say it once another way. */
export function sayHidden(io: Port, id: string) {
  if (mod.popup.said.has(id)) return
  mod.popup.said.add(id)
  void io.ui.toast('Argos needs your approval. Type /argos to review it.')
}

export async function drawPopup(io: Port, ui: Elements[RenderSurface], surface: RenderSurface, popup: Popup, columns: number): Promise<RenderElement> {
  const { Box } = ui
  const width = Math.min(columns, 100)
  const { name, summary, more, deadline, now } = popup
  const look = await io.state.look.read().catch(() => NO_LOOK)
  const request = { name, summary, more, ...(deadline === undefined ? {} : { expires: expiresIn(deadline, now) }) }
  // The press waits for its work: only a pane opened during it is placed in a narrow window.
  const press = (id: string) => popupPress(io, popup.id, id.slice('popup:'.length) as Parameters<typeof popupPress>[2]).catch(() => undefined)
  const act = { press, type: () => undefined, submit: () => undefined } as unknown as Handlers
  return (
    <Box key="popup" flexDirection="column" width={width}>
      {paneRows(popupRows(request, width), ...inkFor(look, surface)).map(row => drawRow(act, ui, row, width, surface === 'terminal'))}
    </Box>
  )
}
