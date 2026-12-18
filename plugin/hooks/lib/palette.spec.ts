import { describe, expect, it } from 'vitest'
import * as palette from './palette'
import { THEMES } from './__tests__/themes'

const { STATUS_COLOURS, ...single } = palette
const keys = [...Object.values(single), ...Object.values(STATUS_COLOURS)]

describe('the palette', () => {
  it('names only theme keys both Claude Code themes define, never a raw colour', () => {
    for (const key of keys) {
      expect(THEMES.dark[key], key).toBeDefined()
      expect(THEMES.light[key], key).toBeDefined()
    }
  })

  it('keeps a figure at rest apart from the marker and the status colours', () => {
    expect([palette.ACCENT, ...Object.values(STATUS_COLOURS)]).not.toContain(palette.FIGURE)
  })
})
