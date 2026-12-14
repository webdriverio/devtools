import { describe, expect, it } from 'vitest'
import type { ReplayResponse } from '@wdio/devtools-shared'

import { ReplayResponder } from '../src/replay-responder.js'

const POLL = 'https://site.test/socket.io/'
const response = (
  url: string,
  occurrence: number,
  body: string
): ReplayResponse => ({
  method: 'GET',
  url,
  occurrence,
  status: 200,
  headers: {},
  body
})

describe('ReplayResponder.match', () => {
  it('lets a request through uncounted before the test starts', () => {
    const responder = new ReplayResponder([response(`${POLL}?t=1`, 0, 'a')])
    expect(responder.match('GET', `${POLL}?t=1`)).toEqual({
      kind: 'uncounted'
    })
  })

  it('takes a call by its own URL first, then by its path, each recorded call once', () => {
    const responder = new ReplayResponder([
      response(`${POLL}?t=1`, 0, 'first'),
      response(`${POLL}?t=2`, 0, 'second')
    ])
    responder.startTest()
    expect(responder.match('GET', `${POLL}?t=2`)).toEqual({
      kind: 'recorded',
      url: `${POLL}?t=2`,
      response: response(`${POLL}?t=2`, 0, 'second')
    })
    expect(responder.match('GET', `${POLL}?t=99`)).toMatchObject({
      kind: 'recorded',
      url: `${POLL}?t=1`,
      response: { body: 'first' }
    })
    expect(responder.match('GET', `${POLL}?t=100`)).toEqual({
      kind: 'unrecorded'
    })
    expect(responder.match('POST', `${POLL}?t=1`)).toEqual({
      kind: 'unrecorded'
    })
  })

  it('stands a call the recording kept no body for, and counts from the test, not its hooks', () => {
    const responder = new ReplayResponder(
      [response('https://site.test/user', 1, 'user')],
      [
        { method: 'GET', url: 'https://site.test/user', beforeTest: true },
        { method: 'GET', url: 'https://site.test/user' },
        { method: 'GET', url: 'https://site.test/user' }
      ]
    )
    responder.startTest()
    // The hook's call is not counted, so the test's first call is occurrence 0, which the recording kept no body for.
    expect(responder.match('GET', 'https://site.test/user')).toEqual({
      kind: 'recorded',
      url: 'https://site.test/user'
    })
    expect(responder.match('GET', 'https://site.test/user')).toMatchObject({
      kind: 'recorded',
      response: { body: 'user' }
    })
    expect(responder.match('GET', 'https://site.test/user')).toEqual({
      kind: 'unrecorded'
    })
  })

  it('knows a path a page was loaded from, so a session that holds no page load holds it whole', () => {
    const responder = new ReplayResponder([
      { ...response('https://site.test/?a=1', 0, '<p/>'), pageLoad: true }
    ])
    expect(responder.sharesPathWithPageLoad('https://site.test/?b=2')).toBe(
      true
    )
    expect(responder.sharesPathWithPageLoad('https://site.test/api')).toBe(
      false
    )
  })
})
