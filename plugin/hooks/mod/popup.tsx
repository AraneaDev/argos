/**
 * The popup for a closed pane: while one of Argos's own tool calls runs, look
 * whether it waits for approval, and show that request above the prompt. It
 * takes no keys until the person goes there with Ctrl+X Tab, and leaves with
 * the request or the call. With the pane open, the pane shows the request.
 */
import type { Elements, RenderElement, RenderSurface } from 'claude-code'

import { ACCENT, STATUS_COLOURS, TITLE } from '../lib/palette'
import { expiresIn } from '../shared/model'
import { readChanges } from './cli'
import { local } from './management'
import type { Port } from './port'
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

export function drawPopup(io: Port, ui: Elements[RenderSurface], popup: Popup, columns: number): RenderElement {
  const { Box, Button, Text } = ui
  // The press waits for its work: only a pane opened during it is placed in a narrow window.
  const button = (key: Parameters<typeof popupPress>[2], hotkey: string, label: string) => (
    <Button key={'popup:' + key} plain hotkey={hotkey} label={label} onPress={() => popupPress(io, popup.id, key).catch(() => undefined)} />
  )
  const waiting = popup.more > 0 ? ' · ' + popup.more + ' more waiting' : ''
  return (
    <Box key="popup" flexDirection="column" width={Math.min(columns, 100)} borderStyle="round" borderColor={STATUS_COLOURS.warn} paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text wrap="truncate-end"><Text color={TITLE} bold>argos</Text>  Approval required</Text>
        {popup.deadline === undefined ? null : <Text color={STATUS_COLOURS.warn}>{expiresIn(popup.deadline, popup.now)}</Text>}
      </Box>
      <Text wrap="truncate-end"><Text bold>{popup.name}</Text>{(popup.summary ? ' · ' + popup.summary : '') + waiting}</Text>
      <Text wrap="wrap">Approve in the Argos pane, or run argos in a terminal.</Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
        <Text color={ACCENT}>Ctrl+X Tab, then</Text>
        {button('pane', 'p', 'Open pane')}
        {button('review', 'v', 'Review')}
        {button('deny', 'n', 'Deny')}
        {button('later', 'l', 'Later')}
      </Box>
    </Box>
  )
}
