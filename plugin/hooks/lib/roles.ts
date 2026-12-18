/**
 * The shared frame's roles as the pane's theme colours. The pane leads: the
 * terminal (`src/terminal/theme.ts`) draws each role in the same Claude
 * theme colour, so both look alike.
 */
import type { ScreenRow, ScreenSegment } from '../shared/model'
import { ACCENT, CHIP_BG, FAINT, SECONDARY, SELECTED_BG, STAT_HUES, STATUS_COLOURS, TITLE } from './palette'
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
  chip: { color: SECONDARY, bg: CHIP_BG },
  // No filled badge or tab: inverseText on a coloured fill is unreadable in some Claude themes.
  badge: { color: STATUS_COLOURS.ok, bold: true },
  tab: { color: ACCENT, bold: true },
  number: { color: STAT_HUES.connections, bold: true },
  good: { color: STATUS_COLOURS.ok },
  bad: { color: STATUS_COLOURS.alert },
}

/** Shared rows as pane rows: each role becomes its style; text, presses and hidden hotkeys stay. */
export function paneRows(rows: ScreenRow[]): Row[] {
  return rows.map(({ key, segments }) => ({
    key,
    segments: segments.map(({ role, ...rest }) => ({ ...rest, ...(role ? styles[role] : {}) })),
  }))
}
