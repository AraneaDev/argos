/** The shared layout's rows in the pane's colours: the house style's own, or Claude Code's theme keys. */
import { ink } from '../shared/ink'
import type { ColourSet } from '../shared/kit/colours'
import { paint } from '../shared/kit/paint'
import type { ScreenRow } from '../shared/model'
import type { Row } from './types'

/** Shared rows as pane rows; text, presses and hidden hotkeys stay. `mono` for a surface with proportional text. */
export function paneRows(rows: ScreenRow[], set: ColourSet, mono = false): Row[] {
  return rows.map(({ key, segments }) => ({
    key,
    segments: segments.map(segment => {
      const { role: _role, tone: _tone, fill: _fill, bold: _bold, ...rest } = segment
      const { color, backgroundColor, bold } = paint(ink(segment), set)
      return {
        ...rest,
        ...(color === undefined ? {} : { color }),
        ...(backgroundColor === undefined ? {} : { bg: backgroundColor }),
        ...(bold ? { bold } : {}),
        ...(mono ? { mono: true as const } : {}),
      }
    }),
  }))
}
