/**
 * The shared frame's roles as the pane's theme colours: the terminal
 * picks its own for the same roles (`src/terminal/theme.ts`), so both draw
 * one layout in the colours that suit them.
 */
import type { ScreenRow, ScreenSegment } from '../shared/model'
import { ACCENT, FAINT, SECONDARY, SELECTED_BG, STATUS_COLOURS, TITLE } from './palette'
import type { Row, Segment } from './types'

type Role = NonNullable<ScreenSegment['role']>
const styles: Record<Role, Omit<Segment, 'text'>> = {
  heading: { color: TITLE, bold: true },
  accent: { color: ACCENT },
  secondary: { color: SECONDARY },
  muted: { dim: true },
  divider: { color: FAINT },
  warning: { color: STATUS_COLOURS.warn },
  selected: { color: ACCENT, bold: true, bg: SELECTED_BG },
  plain: {},
}

/** Shared rows as pane rows: each role becomes its style; text, presses and hidden hotkeys stay. */
export function paneRows(rows: ScreenRow[]): Row[] {
  return rows.map(({ key, segments }) => ({
    key,
    segments: segments.map(({ role, ...rest }) => ({ ...rest, ...(role ? styles[role] : {}) })),
  }))
}
