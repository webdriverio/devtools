import { describe, expect, it } from 'vitest'
import { typingTargetOf } from '../src/trace-actions.js'

describe('typingTargetOf', () => {
  it.each(['setValue', 'addValue', 'sendKeys', 'sendKeysToElement'])(
    'says %s types into the element it names',
    (command) => {
      expect(typingTargetOf(command)).toBe('element')
    }
  )

  it('says keys types wherever focus is', () => {
    expect(typingTargetOf('keys')).toBe('focus')
  })

  it.each(['click', 'clear', 'url', 'constructor', 'toString'])(
    'says %s types nothing',
    (command) => {
      expect(typingTargetOf(command)).toBeUndefined()
    }
  )
})
