import { describe, expect, it } from 'vitest'

import {
  isRemovedText,
  REMOVED_COMMENT,
  REMOVED_EMPTY_TEXT,
  removedTextIndex
} from '../src/removed-text.js'

describe('removedTextIndex', () => {
  it('passes over a comment for a removed text', () => {
    expect(removedTextIndex(['', 'Save', 'now'], null)).toBe(1)
  })

  it('takes a comment, and never a text, for a removed comment', () => {
    expect(removedTextIndex(['Save', ''], REMOVED_COMMENT)).toBe(1)
    expect(removedTextIndex(['Save'], REMOVED_COMMENT)).toBe(-1)
  })

  // Regression: the text beside a removed empty one, as frameworks mark a list's ends with, was removed instead.
  it('takes an empty text for a removed empty text', () => {
    expect(removedTextIndex(['Save', ''], REMOVED_EMPTY_TEXT)).toBe(1)
  })

  it('takes a text emptied as it was removed, which is replayed with what it held', () => {
    expect(removedTextIndex(['Save'], REMOVED_EMPTY_TEXT)).toBe(0)
  })

  it('tells a text or a comment from an element', () => {
    const removed = [null, REMOVED_COMMENT, REMOVED_EMPTY_TEXT, 'e12']
    expect(removed.map(isRemovedText)).toEqual([true, true, true, false])
  })

  it('takes an empty text when no other is left', () => {
    expect(removedTextIndex([''], null)).toBe(0)
    expect(removedTextIndex([], null)).toBe(-1)
  })
})
