/**
 * Text as the pane prints it: measured in display columns and cut to a width.
 * Pure; nothing here reads state.
 *
 * Widths are display columns, measured per grapheme: East Asian wide and
 * emoji graphemes take two, a grapheme of only combining marks none, the
 * rest one. Text is cut only between graphemes, so a cut never splits an
 * emoji sequence or strips a mark from its base.
 */
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const WIDE =
  /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]|[\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]|\p{Extended_Pictographic}/u
const MARKS_ONLY = /^\p{M}+$/u

/** Display columns a grapheme takes in a terminal. */
const graphemeCells = (g: string): number => (MARKS_ONLY.test(g) ? 0 : WIDE.test(g) ? 2 : 1)

/** The graphemes of a string, in order. */
const split = (text: string): string[] => Array.from(graphemes.segment(text), s => s.segment)

/** Text of printable ASCII only: one cell a code unit, no grapheme to split. */
const ASCII = /^[\x20-\x7e]*$/

export const cells = (text: string): number => (ASCII.test(text) ? text.length : cellsOf(text))
const cellsOf = (text: string): number => split(text).reduce((n, g) => n + graphemeCells(g), 0)

/** The leading graphemes that fit in `room` cells, joined. */
function head(chars: string[], room: number): string {
  let used = 0
  let out = ''
  for (const g of chars) {
    used += graphemeCells(g)
    if (used > room) break
    out += g
  }
  return out
}

/** `text` cut to `width` cells, the last one an ellipsis when anything was cut. */
export function fit(text: string, width: number): string {
  if (width <= 0) return ''
  return cells(text) <= width ? text : `${head(split(text), width - 1)}…`
}
