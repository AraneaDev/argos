import { describe, expect, it } from 'vitest'

import { paneRows } from './roles'

const one = (role: Parameters<typeof paneRows>[0][number]['segments'][number]['role']) =>
  paneRows([{ key: 'r', segments: [{ text: 'x', role }] }])[0]!.segments[0]!

describe('shared frame roles in the pane', () => {
  it('maps each role to a Claude Code theme style', () => {
    expect(one('heading')).toEqual({ text: 'x', color: 'claude', bold: true })
    expect(one('accent')).toEqual({ text: 'x', color: 'suggestion' })
    expect(one('secondary')).toEqual({ text: 'x', color: 'inactive' })
    expect(one('muted')).toEqual({ text: 'x', dim: true })
    expect(one('divider')).toEqual({ text: 'x', color: 'subtle' })
    expect(one('warning')).toEqual({ text: 'x', color: 'warning' })
    expect(one('selected')).toEqual({ text: 'x', color: 'suggestion', bold: true, bg: 'userMessageBackground' })
    expect(one('plain')).toEqual({ text: 'x' })
    expect(one(undefined)).toEqual({ text: 'x' })
  })

  it('keeps presses and hidden hotkeys as they are', () => {
    const press = { id: 'row:0', label: 'analytics' }
    const [row] = paneRows([{ key: 'r', segments: [{ text: 'analytics', role: 'selected', press }, { text: '', hidden: true, press: { id: 'hotkey:up', label: 'k', hotkey: 'k' } }] }])
    expect(row!.segments[0]!.press).toBe(press)
    expect(row!.segments[1]).toEqual({ text: '', hidden: true, press: { id: 'hotkey:up', label: 'k', hotkey: 'k' } })
    expect('role' in row!.segments[0]!).toBe(false)
  })
})
