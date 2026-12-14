import { describe, expect, it } from 'vitest'

import {
  REPLAY_GUARD_GLOBAL,
  replayGuardOf,
  replayGuardPreload,
  replayPathKey
} from '../src/replay-guard.js'

describe('replayPathKey', () => {
  it('keeps the method, origin and path, and drops the query and fragment', () => {
    expect(
      replayPathKey('get', 'https://randomuser.me/socket.io/?EIO=4&t=abc#x')
    ).toBe('GET https://randomuser.me/socket.io/')
    expect(replayPathKey('POST', 'http://127.0.0.1:4570/user')).toBe(
      'POST http://127.0.0.1:4570/user'
    )
  })

  it('keeps a non-http URL whole, less its fragment', () => {
    expect(replayPathKey('GET', 'data:text/plain,x#y')).toBe(
      'GET data:text/plain,x'
    )
    expect(replayPathKey('GET', 'not a url')).toBe('GET not a url')
  })
})

describe('replayGuardOf', () => {
  it('lists each recorded path once, hooks included', () => {
    expect(
      replayGuardOf([
        { method: 'GET', url: 'https://a.test/api?x=1' },
        { method: 'GET', url: 'https://a.test/api?x=2' },
        { method: 'POST', url: 'https://a.test/login' }
      ])
    ).toEqual({
      paths: ['GET https://a.test/api', 'POST https://a.test/login']
    })
  })
})

describe('replayGuardPreload', () => {
  it('sets the guard on the top frame only', () => {
    const top = {} as Record<string, unknown> & { top?: unknown }
    top.top = top
    const run = new Function(
      'window',
      `return (${replayGuardPreload({ paths: ['GET https://a.test/x'] })})()`
    )
    run(top)
    expect(top[REPLAY_GUARD_GLOBAL]).toEqual({
      paths: ['GET https://a.test/x']
    })
    const frame = { top } as Record<string, unknown>
    run(frame)
    expect(frame[REPLAY_GUARD_GLOBAL]).toBeUndefined()
  })
})
