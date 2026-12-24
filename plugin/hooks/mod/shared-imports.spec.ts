import { readdirSync, readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

// Claude Code loads the copied sources as they are: a `.js` suffix on a sibling would not resolve.
describe('the shared sources copied into the pane', () => {
  const dir = new URL('../shared/', import.meta.url)
  for (const name of readdirSync(dir, { recursive: true }).map(String).filter(file => file.endsWith('.ts'))) {
    it(`${name} imports its siblings without a .js suffix`, () => {
      expect(readFileSync(new URL(name, dir), 'utf8')).not.toMatch(/from '\.\/[\w/-]+\.js'/)
    })
  }
})
