import { describe, expect, it } from 'vitest'

import {
  REPLAY_BLOCKED_SHOWN,
  REPLAY_GUARD_GLOBAL,
  replayBlockedNote,
  replayGuardOf,
  replayGuardPreload,
  replayPathKey,
  replayRequestKey,
  replayRequestLabel,
  replayUrlParts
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

  it('reads the URL as a browser does: an IPv6 host, dot segments, unsafe characters', () => {
    expect(replayPathKey('GET', 'http://[::1]:8080/a?b=1')).toBe(
      'GET http://[::1]:8080/a'
    )
    expect(replayPathKey('GET', 'https://Site.Test:443/a/./b/../c d?x')).toBe(
      'GET https://site.test/a/c%20d'
    )
  })

  it('keeps a non-http URL whole, less its fragment', () => {
    expect(replayPathKey('GET', 'data:text/plain,x#y')).toBe(
      'GET data:text/plain,x'
    )
    expect(replayPathKey('GET', 'not a url')).toBe('GET not a url')
  })
})

describe('replayUrlParts', () => {
  it('splits an http URL as the intercept pattern holds it', () => {
    expect(replayUrlParts('http://[::1]:8080/a?b')).toEqual({
      scheme: 'http',
      host: '[::1]',
      port: '8080',
      pathname: '/a'
    })
    expect(replayUrlParts('https://a.test')).toEqual({
      scheme: 'https',
      host: 'a.test',
      pathname: '/'
    })
    expect(replayUrlParts('data:,x')).toBeUndefined()
  })
})

describe('replayRequestKey', () => {
  it('upper-cases the method and drops the fragment', () => {
    expect(replayRequestKey('get', 'https://a.test/x?y#z')).toBe(
      'GET https://a.test/x?y'
    )
  })
})

describe('replayGuardOf', () => {
  it('lists each recorded path once, hooks included', () => {
    expect(
      replayGuardOf({
        responses: [],
        requests: [
          { method: 'GET', url: 'https://a.test/api?x=1' },
          { method: 'GET', url: 'https://a.test/api?x=2' },
          { method: 'POST', url: 'https://a.test/login' }
        ]
      })
    ).toEqual({
      paths: ['GET https://a.test/api', 'POST https://a.test/login']
    })
  })

  it('reads the responses without a request list, and an empty list as none', () => {
    const responses = [{ method: 'GET', url: 'https://a.test/r' }]
    expect(replayGuardOf({ responses })).toEqual({
      paths: ['GET https://a.test/r']
    })
    expect(replayGuardOf({ responses, requests: [] })).toEqual({ paths: [] })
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

describe('replayBlockedNote', () => {
  it('names the first blocked requests and counts the rest', () => {
    expect(replayRequestLabel('get', 'https://a.test/x')).toBe(
      'GET https://a.test/x'
    )
    expect(replayBlockedNote(['GET https://a.test/x'])).toBe(
      'replay: blocked 1 request(s) the recording does not have: GET https://a.test/x'
    )
    const many = Array.from(
      { length: REPLAY_BLOCKED_SHOWN + 2 },
      (_, i) => `GET https://a.test/${i}`
    )
    expect(replayBlockedNote(many)).toMatch(
      /: GET https:\/\/a\.test\/0, .* and 2 more$/
    )
  })
})
