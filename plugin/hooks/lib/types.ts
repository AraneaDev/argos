/** The shapes the pane draws with: styled segments and the rows they make up. Types only. */
/** A pressable segment: drawn as a plain Button, `hotkey: label` when it has a hotkey. */
export type Press = { id: string; label: string; hotkey?: string }
/** A one-line text field: drawn as an Input keyed `id`, holding `value`. */
export type Field = { id: string; value: string; placeholder: string; /** A new input is drawn when this changes, holding `value` again. */ epoch?: number }

/**
 * A run of text in one style. `color` and `bg` (laid under it) are a colour of the
 * house style or a Claude Code theme key; `dim` marks secondary text, drawn in
 * the theme's `inactive`; `mono` asks for the monospaced font. `hidden` marks a pressable with no text
 * that is drawn out of sight: it exists only so its `press.hotkey` keeps
 * working.
 */
export type Segment = { text: string; color?: string; dim?: boolean; bold?: boolean; bg?: string; mono?: true; press?: Press; field?: Field; hidden?: true }
/** One line of the pane. */
export type Row = { key: string; segments: Segment[] }
