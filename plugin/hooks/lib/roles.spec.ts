import { describe, expect, it } from 'vitest'

import { COLOURS } from '../shared/kit/colours'
import { THEMES } from './__tests__/themes'
import { paneRows } from './roles'

type Role = Parameters<typeof paneRows>[0][number]['segments'][number]['role']
const one = (role: Role, set: Parameters<typeof paneRows>[1], extra = {}) =>
  paneRows([{ key: 'r', segments: [{ text: 'x', role, ...extra }] }], set)[0]!.segments[0]!

describe('shared frame roles in the pane', () => {
  it('draws the house style in its dark and light colours', () => {
    expect(one('heading', 'dark')).toEqual({ text: 'x', color: COLOURS.dark.second, bold: true })
    expect(one('accent', 'light')).toEqual({ text: 'x', color: COLOURS.light.accent })
    expect(one('selected', 'dark', { fill: 'selected' })).toEqual({ text: 'x', color: COLOURS.dark.text, bold: true, bg: COLOURS.dark.selected })
  })

  it('draws with theme keys of Claude Code when the house colours cannot be shown', () => {
    for (const role of ['heading', 'accent', 'muted', 'warning', 'selected', 'tab', 'good', 'bad', 'plain'] as const) {
      const { color } = one(role, 'claude')
      if (color === undefined) continue
      expect(THEMES.dark[color], role).toBeDefined()
      expect(THEMES.light[color], role).toBeDefined()
    }
  })

  it('makes quiet text lighter on the selected row', () => {
    expect(one('muted', 'dark').color).toBe(COLOURS.dark.quiet)
    expect(one('muted', 'dark', { fill: 'selected' }).color).toBe(COLOURS.dark.quietSelected)
  })

  it('asks for the monospaced font only when told to', () => {
    const rows = [{ key: 'r', segments: [{ text: 'x' }] }]
    expect(paneRows(rows, 'claude', true)[0]!.segments[0]!.mono).toBe(true)
    expect(paneRows(rows, 'claude')[0]!.segments[0]!.mono).toBeUndefined()
  })

  it('keeps presses and hidden hotkeys as they are', () => {
    const press = { id: 'row:0', label: 'analytics' }
    const [row] = paneRows([{ key: 'r', segments: [{ text: 'analytics', role: 'selected', press }, { text: '', hidden: true, press: { id: 'hotkey:up', label: 'k', hotkey: 'k' } }] }], 'dark')
    expect(row!.segments[0]!.press).toBe(press)
    expect(row!.segments[1]).toEqual({ text: '', hidden: true, press: { id: 'hotkey:up', label: 'k', hotkey: 'k' } })
    expect('role' in row!.segments[0]!).toBe(false)
  })
})
