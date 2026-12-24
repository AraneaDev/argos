// AraneaDev UI kit 0.1.0, a copy from aranea-marketplace/ui-kit. Do not edit it here.
import { clean } from './cells.js'
import type { ColourSet } from './colours.js'
import { paint } from './paint.js'
import type { Segment } from './parts.js'

/** The 16-colour names tokens.json uses, as the code of the text colour. */
const BASIC: Readonly<Record<string, number>> = { gray: 90, redBright: 91, greenBright: 92, yellow: 33, magentaBright: 95 }

/** The nearest of the 256 colours, worked out the way Ink does, so both draw the same. */
function indexed([r, g, b]: readonly [number, number, number]): number {
  if (r === g && g === b) return r < 8 ? 16 : r > 248 ? 231 : Math.round(((r - 8) / 247) * 24) + 232
  const step = (value: number): number => Math.round((value / 255) * 5)
  return 16 + 36 * step(r) + 6 * step(g) + step(b)
}

function code(colour: string, set: ColourSet, layer: 38 | 48): string {
  const basic = BASIC[colour]
  if (basic !== undefined) return String(layer === 48 ? basic + 10 : basic)
  const rgb = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)) as [number, number, number]
  return set === 'dark256' ? `${layer};5;${indexed(rgb)}` : `${layer};2;${rgb.join(';')}`
}

/**
 * A row as one line for a plain terminal.
 * @param row The row.
 * @param set The colours. Claude's theme keys mean nothing outside a pane.
 * @param options.noColor Give plain text, as NO_COLOR asks.
 */
export function ansi(row: readonly Segment<unknown>[], set: Exclude<ColourSet, 'claude'>, options: { noColor?: boolean } = {}): string {
  return row
    .map((segment) => {
      const text = clean(segment.text)
      const { color, backgroundColor, bold } = paint(segment, set)
      const codes = [
        ...(bold ? ['1'] : []),
        ...(color === undefined ? [] : [code(color, set, 38)]),
        ...(backgroundColor === undefined ? [] : [code(backgroundColor, set, 48)]),
      ]
      return options.noColor || codes.length === 0 || text === '' ? text : `\u001b[${codes.join(';')}m${text}\u001b[0m`
    })
    .join('')
}
