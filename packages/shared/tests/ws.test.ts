import { describe, it, expect } from 'vitest'
import { SESSION_SCOPES, isSessionScope } from '../src/ws.js'

describe('isSessionScope', () => {
  it('accepts every session scope', () => {
    for (const scope of SESSION_SCOPES) {
      expect(isSessionScope(scope)).toBe(true)
    }
  })

  it('rejects worker-level and control scopes', () => {
    for (const scope of [
      'suites',
      'testStopped',
      'clearExecutionData',
      'nope'
    ]) {
      expect(isSessionScope(scope)).toBe(false)
    }
  })
})
