import { describe, expect, it } from 'vitest'
import { cells } from './text'

describe('display width', () => {
  it('counts wide characters as two cells', () => expect(cells('漢字')).toBe(4))
  it('counts an emoji as two cells', () => expect(cells('a😀')).toBe(3))
  it('counts a combining mark as nothing', () => expect(cells('e\u0301')).toBe(1))
})
