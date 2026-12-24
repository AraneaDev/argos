/**
 * What the pane draws: its model from state, the laid-out rows as elements.
 * Drawing reads state but acts on nothing: what a press does is handed in
 * ({@link Handlers}), and nothing it reads is started from here (the loaders
 * run on timers).
 */
import type { Elements, RenderElement, RenderNode, RenderSurface, UiPressArgument } from 'claude-code'

import { dimRow, pressLabel, textStyle } from '../lib/rows'
import { cells } from '../lib/text'
import type { Row, Segment } from '../lib/types'
import { managedHandlers, type Handlers } from './actions'
import { paneRows } from '../lib/roles'
import { alertFrame, approvalAlert, screenFrame, screens } from '../shared/model'
import { layoutFrame, paneMargin } from '../shared/frame'
import { chooseForPane } from '../shared/kit/colours'
import { NO_LOOK, type Look } from '../shared/kit/look'
import { reduce } from '../shared/reduce'
import type { Port } from './port'
import { initialView } from '../shared/model'

/** A segment no press or field sets apart: plain text. */
const plain = (s: Segment): boolean => s.press === undefined && s.field === undefined

/**
 * The room each field of a row `columns` wide takes, by the field's index: a
 * field takes the blank cells laid out after it (`next` is the first
 * segment past them) and stops where the row's next drawn segment (a card's
 * frame) begins.
 */
export function fieldRooms(segments: readonly Segment[], columns: number): Map<number, { room: number; next: number }> {
  const rooms = new Map<number, { room: number; next: number }>()
  let x = 0
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]!
    if (s.field === undefined) {
      x += s.hidden === true ? 0 : cells(s.text)
      continue
    }
    let next = i + 1
    while (next < segments.length && plain(segments[next]!) && segments[next]!.bg === undefined && /^ *$/.test(segments[next]!.text)) next++
    const trailing = segments.slice(next).reduce((n, t) => n + (t.hidden === true ? 0 : cells(t.text)), 0)
    const room = Math.max(1, columns - x - trailing)
    rooms.set(i, { room, next })
    x += room
    i = next - 1
  }
  return rooms
}

/**
 * One segment as an element: a pressable segment is a plain Button, a field
 * an Input, any other a Text. A Button with a background (the open tab, the
 * marked row) stands in a Box of that colour, which it cannot take itself.
 *
 * Nothing a segment draws can wrap or push its row wider: every Text cuts at
 * its edge (`truncate-end`) inside a row exactly as wide as the pane; a
 * Button takes no colour itself, so its Text carries the segment's; it draws the
 * segment's own text as its label ({@link pressLabel}), so
 * it takes exactly the cells the layout gave it; a field's Box takes the
 * rest of its row (`room`). Off the terminal a Button and a field are the
 * surface's own, whose width the pane cannot know in cells: the row's width
 * and overflow clip them at its edge.
 */
function drawSegment(act: Handlers, ui: Elements[RenderSurface], s: Segment, terminal: boolean, room: number, more: Segment[] = []) {
  const { Box, Button, Text } = ui
  // Every surface but mobile has a text field; there a field is shown as text.
  const Input = 'Input' in ui ? ui.Input : undefined
  const native = s.press !== undefined || s.field !== undefined
  const width = s.field !== undefined && Input !== undefined ? Math.max(1, room) : [s, ...more].reduce((n, piece) => n + cells(piece.text), 0)
  const sized = !native || terminal ? { width } : {}
  const framed = (element: RenderNode, key?: string, bg?: string) => (
    <Box {...(key === undefined ? {} : { key })} {...sized} flexShrink={0} {...(bg === undefined ? {} : { backgroundColor: bg })}>
      {element}
    </Box>
  )
  // A Button draws exactly its segment's cells: only a tint needs a Box under it.
  const ground = (key: string, element: RenderNode) => (s.bg === undefined ? element : framed(element, `${key}-bg`, s.bg))
  if (s.field && Input !== undefined) {
    const key = 'field:' + s.field.id
    return framed(
      <Input
        key={key}
        value={s.field.value}
        placeholder={s.field.placeholder}
        submitLabel="apply"
        autoFocus
        onInput={(value: string) => act.type(s.field!.id, value)}
        onSubmit={(value: string) => act.submit(s.field!.id, value)}
      />,
    )
  }
  if (s.press && s.hidden) {
    // Out of sight, there only for its hotkey (a tab drawn as its digit alone).
    return (
      <Box key={s.press.id} display="none">
        <Button key={s.press.id} plain label={s.press.label} {...(s.press.hotkey === undefined ? {} : { hotkey: s.press.hotkey })} onPress={(pressed: UiPressArgument) => act.press(s.press!.id, pressed.surface)} />
      </Box>
    )
  }
  if (s.press && more.length > 0) {
    const pieces = [{ ...s, text: pressLabel(s) }, ...more]
    return ground(
      s.press.id,
      <Button key={s.press.id} plain label={pieces.map(piece => piece.text).join('')} {...(s.press.hotkey === undefined ? {} : { hotkey: s.press.hotkey })} onPress={(pressed: UiPressArgument) => act.press(s.press!.id, pressed.surface)}>
        {textRun(Text, pieces)}
      </Button>,
    )
  }
  if (s.press) {
    return ground(
      s.press.id,
      <Button
        key={s.press.id}
        plain
        label={pressLabel(s)}
        {...(s.press.hotkey === undefined ? {} : { hotkey: s.press.hotkey })}
        {...(s.dim ? { dimColor: true } : {})}
        onPress={(pressed: UiPressArgument) => act.press(s.press!.id, pressed.surface)}
      >
        {Object.keys(textStyle(s)).length === 0 ? pressLabel(s) : <Text {...textStyle(s)}>{pressLabel(s)}</Text>}
      </Button>,
    )
  }
  return (
    <Text wrap="truncate-end" {...textStyle(s)}>
      {s.text}
    </Text>
  )
}

/** A run of segments with neighbours of one style joined, so each style change is one piece; blank cells take any style. */
function mergedRun(run: Segment[]): Segment[] {
  const out: Segment[] = []
  for (const piece of run) {
    const r = piece.bg === undefined && /^ *$/.test(piece.text) ? { text: piece.text } : piece
    const last = out[out.length - 1]
    const same = last !== undefined && JSON.stringify(textStyle(last)) === JSON.stringify(textStyle(r))
    if (same) out[out.length - 1] = { ...last, text: last.text + r.text }
    else out.push(r)
  }
  return out
}

/** A run of plain segments as one Text that cuts at its edge: a lone segment styled itself, else its styled pieces nested in it and the rest bare strings. */
function textRun(Text: Elements[RenderSurface]['Text'], run: Segment[]): RenderNode {
  const pieces = mergedRun(run)
  if (pieces.length === 1) {
    return (
      <Text wrap="truncate-end" {...textStyle(pieces[0]!)}>
        {pieces[0]!.text}
      </Text>
    )
  }
  return <Text wrap="truncate-end" {...(run[0]?.mono ? { mono: true } : {})}>{pieces.map(r => (Object.keys(textStyle(r)).length === 0 ? r.text : <Text {...textStyle(r)}>{r.text}</Text>))}</Text>
}

/**
 * One laid-out row as elements (see {@link drawSegment}): a Box exactly
 * `columns` wide that clips what passes its edge, so a row can neither wrap
 * nor widen the pane. A run of plain text is one Text, its styled pieces
 * nested in it: a tall pane stays far inside the engine's bounds.
 */
export function drawRow(act: Handlers, ui: Elements[RenderSurface], row: Row, columns: number, terminal: boolean) {
  const { Box, Text } = ui
  const drawn: RenderNode[] = []
  const rooms = fieldRooms(row.segments, columns)
  let x = 0
  for (let i = 0; i < row.segments.length; i++) {
    const s = row.segments[i]!
    const field = rooms.get(i)
    if (field !== undefined) {
      drawn.push(drawSegment(act, ui, s, terminal, field.room))
      x += field.room
      i = field.next - 1
      continue
    }
    if (!plain(s)) {
      // Neighbours with one press are one button.
      const more: Segment[] = []
      while (!s.hidden && s.press && row.segments[i + 1]?.press?.id === s.press.id) more.push(row.segments[++i]!)
      drawn.push(drawSegment(act, ui, s, terminal, columns - x, more))
      x += s.hidden === true ? 0 : [s, ...more].reduce((n, piece) => n + cells(piece.text), 0)
      continue
    }
    const run: Segment[] = [s]
    while (i + 1 < row.segments.length && plain(row.segments[i + 1]!)) run.push(row.segments[++i]!)
    x += run.reduce((n, r) => n + cells(r.text), 0)
    drawn.push(textRun(Text, run))
  }
  return (
    <Box key={row.key} flexDirection="row" width={columns} overflow="hidden">
      {drawn}
    </Box>
  )
}

/** What the rows of a surface are drawn with: the colours, and whether to ask for the monospaced font. */
export function inkFor(look: Look, surface: RenderSurface): [ReturnType<typeof chooseForPane>, boolean] {
  return [chooseForPane({ theme: look.theme, surface, depth: look.depth }), surface !== 'terminal' && look.canScroll]
}

/** The pane when it could not be drawn: one dim line saying why. */
export function failurePane(act: Handlers, ui: Elements[RenderSurface], columns: number, terminal: boolean, err: unknown): RenderElement {
  const { Box } = ui
  const why = err instanceof Error ? err.message : String(err)
  return (
    <Box key="pane" flexDirection="column">
      {drawRow(act, ui, dimRow('failure', `argos: the pane could not be drawn (${why})`, Math.max(1, columns)), Math.max(1, columns), terminal)}
    </Box>
  )
}

export async function drawManaged(io: Port, ui: Elements[RenderSurface], surface: RenderSurface, props: { bodyColumns: number; scroll?: { bodyRows: number } }): Promise<RenderElement> {
  const { Box } = ui
  const current = await io.state.managed.read().catch(() => null)
  if (!current) return failurePane(managedHandlers(io, initialView()), ui, props.bodyColumns, surface === 'terminal', 'state unavailable')
  const view = reduce(current, { type: 'resize', width: props.bodyColumns, height: props.scroll?.bodyRows || 40 })
  const act = managedHandlers(io, view)
  const look = await io.state.look.read().catch(() => NO_LOOK)
  const margin = paneMargin(view.width, view.height)
  const width = Math.max(1, view.width - 2 * margin)
  const alert = approvalAlert(view)
  if (alert) {
    const rows = paneRows(layoutFrame(alertFrame(view, alert), width, view.height), ...inkFor(look, surface))
    // Hidden hotkeys: v, n, b (Later) and a work without a visible prefix on each button.
    rows[0]?.segments.push(...([['v', 'v'], ['n', 'n'], ['escape', 'b'], ['a', 'a']] as const).map(([key, hotkey]) => ({
      text: '', hidden: true as const, press: { id: 'hotkey:' + key, label: hotkey, hotkey },
    })))
    return <Box key="approval" flexDirection="column" paddingX={margin}>{rows.map(row => drawRow(act, ui, row, width, surface === 'terminal'))}</Box>
  }
  const rows: Row[] = paneRows(layoutFrame(screenFrame(view, 'pane'), width, view.height), ...inkFor(look, surface))
  const badge = rows[0]?.segments.find(s => s.press?.id === 'tab:approvals')?.press
  if (badge) badge.id = 'pending'
  // The ui.key hook takes arrows, Enter and Escape. h, l, k, j, d and b stay as hidden
  // fallbacks for a pane seated full, where that hook is not raised.
  const keys = [
    ['v', 'v'], ['n', 'n'],
    ['left', 'h'], ['right', 'l'], ['up', 'k'], ['down', 'j'], ['escape', 'b'], ['enter', 'd'], ['a', 'a'],
  ] as const
  const bindings = keys
  // Hidden hotkeys avoid Claude adding a visible prefix to each button.
  const digits = screens.slice(0, 9).map((_, i) => [String(i + 1), String(i + 1)] as const)
  rows[0]?.segments.push(...[...digits, ...bindings].map(([key, hotkey]) => ({
    text: '', hidden: true as const, press: { id: 'hotkey:' + key, label: hotkey, hotkey },
  })))
  return (
    <Box key="pane" flexDirection="column" paddingX={margin}>
      {rows.map(row => drawRow(act, ui, row, width, surface === 'terminal'))}
    </Box>
  )
}
