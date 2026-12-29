import { describe, expect, it } from 'vitest'

import { REMOVED_COMMENT, removedTextIndex } from '../src/removed-text.js'

describe('removedTextIndex', () => {
  it('passes over a comment for a removed text', () => {
    expect(removedTextIndex(['', 'Save', 'now'], null)).toBe(1)
  })

  it('takes a comment, and never a text, for a removed comment', () => {
    expect(removedTextIndex(['Save', ''], REMOVED_COMMENT)).toBe(1)
    expect(removedTextIndex(['Save'], REMOVED_COMMENT)).toBe(-1)
  })

  it('takes an empty text when no other is left', () => {
    expect(removedTextIndex([''], null)).toBe(0)
    expect(removedTextIndex([], null)).toBe(-1)
  })
})
