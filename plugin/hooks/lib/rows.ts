/** Labels, styles and rows the pane draws from. Pure: nothing here reads state. */
import { fit } from './text'
import type { Row, Segment } from './types'

/** Claude Code's theme key for secondary text. */
const SECONDARY = 'inactive'

/**
 * The label a pressable segment's Button is drawn with: the segment's own
 * text, less the `k: ` the engine draws before a hotkey's label itself. The
 * layout fits a segment's text to the cells it has (a box's name is cut with
 * an ellipsis), so the Button draws exactly what was laid out; `press.label`
 * may still hold the whole name, which would widen the row or wrap it.
 */
export function pressLabel(s: Segment): string {
  const hotkey = s.press?.hotkey
  const prefix = hotkey === undefined ? '' : `${hotkey}: `
  return prefix !== '' && s.text.startsWith(prefix) ? s.text.slice(prefix.length) : s.text
}

/** How a segment's `Text` is styled: its colour, else `inactive` when dim; bold; the background laid under it. */
export function textStyle(s: Segment): { color?: string; bold?: boolean; backgroundColor?: string; mono?: true } {
  const color = s.color ?? (s.dim ? SECONDARY : undefined)
  return { ...(color === undefined ? {} : { color }), ...(s.bold ? { bold: true } : {}), ...(s.bg === undefined ? {} : { backgroundColor: s.bg }), ...(s.mono ? { mono: true } : {}) }
}
export const dimRow = (key: string, text: string, columns: number): Row => ({ key, segments: [{ text: fit(text, columns), dim: true }] })
