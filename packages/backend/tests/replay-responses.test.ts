import { describe, it, expect } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'

import {
  replayRequests,
  replayResponses
} from '../src/baseline/replay-responses.js'

const T0 = 1_800_000_000_000

const driver = (
  id: string,
  start: number,
  extra: Partial<NetworkRequest> = {}
): NetworkRequest => ({
  id,
  url: 'https://site.test/api/poll',
  method: 'GET',
  type: 'fetch',
  status: 200,
  timestamp: T0 + start + 5,
  startTime: T0 + start,
  endTime: T0 + start + 20,
  wallTime: T0 + start,
  responseHeaders: { 'content-type': 'application/json' },
  responseBody: `{"id":"${id}"}`,
  ...extra
})

const attempt = (networkRequests: NetworkRequest[]) => ({
  networkRequests,
  window: { start: T0, end: T0 + 10_000 }
})

describe('replayResponses', () => {
  it('numbers each call to one method and URL in start order', () => {
    const served = replayResponses(
      attempt([driver('second', 300), driver('first', 100)])
    )
    expect(served.map((r) => [r.occurrence, r.body])).toEqual([
      [0, '{"id":"first"}'],
      [1, '{"id":"second"}']
    ])
  })

  // Regression: both got the same number, so one answer took the other's place.
  it('numbers two loads of one page that differ after the # alone', () => {
    const at = (id: string, start: number, hash: string) =>
      driver(id, start, { url: `https://site.test/app#${hash}` })
    const served = replayResponses(
      attempt([at('login', 100, '/login'), at('home', 300, '/home')])
    )
    expect(served.map((r) => r.occurrence)).toEqual([0, 1])
  })

  it('counts a row it cannot serve, so later calls keep the occurrence the rerun sees', () => {
    const served = replayResponses(
      attempt([
        driver('no-body', 100, { responseBody: undefined }),
        driver('failed', 200, { status: 0 }),
        driver('third', 300)
      ])
    )
    expect(served.map((r) => [r.occurrence, r.body])).toEqual([
      [2, '{"id":"third"}']
    ])
  })

  it('leaves out a setup request that started before the test, so the test’s own call is occurrence 0', () => {
    const served = replayResponses(
      attempt([driver('setup', -50), driver('test', 100)])
    )
    expect(served.map((r) => [r.occurrence, r.body])).toEqual([
      [0, '{"id":"test"}']
    ])
  })

  it('counts a suite from its first test’s start, leaving out its before-all hooks', () => {
    const served = replayResponses({
      ...attempt([driver('hook', 20), driver('test', 300)]),
      steps: [
        { uid: 't2', start: T0 + 500 },
        { uid: 't1', start: T0 + 200 },
        { uid: 'no-start' }
      ]
    })
    expect(served.map((r) => [r.occurrence, r.body])).toEqual([
      [0, '{"id":"test"}']
    ])
  })

  it('marks a page load (a row carrying its navigation), which a ChromeDriver rerun never holds', () => {
    const [page, call] = replayResponses(
      attempt([
        driver('b1', 0, {
          url: 'https://site.test/login',
          type: 'document',
          navigation: 'nav-1',
          responseBody: '<h1>Login</h1>'
        }),
        driver('b2', 10)
      ])
    )
    expect(page).toMatchObject({
      url: 'https://site.test/login',
      pageLoad: true
    })
    expect(call).not.toHaveProperty('pageLoad')
  })

  it('serves only http(s) rows the driver listed', () => {
    const page: NetworkRequest = { ...driver('page', 100), wallTime: undefined }
    const socket = driver('ws', 100, { url: 'wss://site.test/live' })
    const extension = driver('ext', 100, {
      url: 'chrome-extension://abc/script.js'
    })
    expect(replayResponses(attempt([page, socket, extension]))).toEqual([])
  })

  it('says a text body is UTF-8, as it is sent, whatever the server encoded it in', () => {
    const typed = (type: string) =>
      replayResponses(
        attempt([
          driver('a', 100, { responseHeaders: { 'Content-Type': type } })
        ])
      )[0]?.headers['Content-Type']
    expect(typed('text/html; charset=iso-8859-1')).toBe(
      'text/html;charset=utf-8'
    )
    expect(typed('text/html')).toBe('text/html;charset=utf-8')
    expect(typed('application/json')).toBe('application/json')
  })

  it('drops encoding, length and hop-by-hop headers and any redacted value', () => {
    const [served] = replayResponses(
      attempt([
        driver('a', 100, {
          statusText: 'OK',
          responseHeaders: {
            'content-type': 'application/json',
            'Content-Encoding': 'gzip',
            'content-length': '42',
            'transfer-encoding': 'chunked',
            Trailer: 'Expires',
            Connection: 'keep-alive, X-Transport',
            'x-transport': 'close',
            'set-cookie': '••••'
          }
        })
      ])
    )
    expect(served.statusText).toBe('OK')
    expect(served.headers).toEqual({ 'content-type': 'application/json' })
  })
})

describe('replayResponses: a response with no content', () => {
  it("serves a call's recorded response that has no content with an empty body, and leaves out one whose body was not kept or a page's own file", () => {
    const served = replayResponses(
      attempt([
        driver('beacon', 100, {
          status: 204,
          responseBody: undefined,
          destination: ''
        }),
        driver('empty', 110, {
          responseBody: undefined,
          responseHeaders: { 'Content-Length': '0' },
          destination: ''
        }),
        driver('unkept', 120, { responseBody: undefined, destination: '' }),
        driver('script', 130, {
          status: 304,
          responseBody: undefined,
          destination: 'script'
        })
      ])
    )
    expect(
      served.map(({ occurrence, status, body }) => ({
        occurrence,
        status,
        body
      }))
    ).toEqual([
      { occurrence: 0, status: 204, body: '' },
      { occurrence: 1, status: 200, body: '' }
    ])
  })
})

describe('replayResponses: a form submit that redirects', () => {
  it('serves the redirect too, so the page it led to is reached without the server', () => {
    const redirect = {
      method: 'POST',
      status: 303,
      destination: 'document',
      responseBody: undefined
    } as const
    const served = replayResponses(
      attempt([
        driver('submit', 100, {
          ...redirect,
          responseHeaders: { Location: '/login' }
        }),
        driver('nowhere', 110, { ...redirect, responseHeaders: {} }),
        driver('masked', 120, {
          ...redirect,
          responseHeaders: { Location: '/reset?token=••••' }
        })
      ])
    )
    expect(served).toEqual([
      expect.objectContaining({
        status: 303,
        body: '',
        headers: { Location: '/login' },
        pageLoad: true
      })
    ])
  })
})

it('marks a response whose cookies the recording masked', () => {
  const served = replayResponses(
    attempt([
      driver('a', 100, {
        responseHeaders: { 'Set-Cookie': 'sid=••••; HttpOnly' }
      }),
      driver('b', 110, { responseHeaders: { 'Set-Cookie': 'theme=dark' } })
    ])
  )
  expect(served.map((each) => each.cookiesWithheld)).toEqual([true, undefined])
})

describe('a call whose connection broke after its status arrived', () => {
  const broken = attempt([
    driver('broken', 100, {
      destination: '',
      status: 200,
      error: 'net::ERR_CONNECTION_RESET',
      responseBody: 'half'
    }),
    driver('left', 110, {
      destination: '',
      status: 200,
      error: 'net::ERR_ABORTED',
      responseBody: undefined
    })
  ])

  it('fails again and is given no answer', () => {
    expect(replayRequests(broken).map(({ failed }) => failed)).toEqual([
      true,
      undefined
    ])
    expect(replayResponses(broken)).toEqual([])
  })
})

describe('replayRequests', () => {
  it('marks a page the server answered with what a replay cannot give back, but no frame of it', () => {
    const page = {
      destination: 'document',
      responseBody: undefined,
      status: 200
    } as const
    expect(
      replayRequests(
        attempt([
          driver('pdf', 100, page),
          driver('kept', 110, { ...page, responseBody: '<p/>' }),
          driver('frame', 120, { ...page, destination: 'iframe' }),
          driver('never', 130, { ...page, status: undefined })
        ])
      ).map(({ unkept }) => unkept)
    ).toEqual([true, undefined, undefined, undefined])
  })

  it('lists every request in start order, served or not, marking those before the test', () => {
    expect(
      replayRequests(
        attempt([
          driver('test', 100, { responseBody: undefined }),
          driver('setup', -50, { url: 'https://site.test/login' }),
          driver('data', 50, { url: 'data:text/plain,x' })
        ])
      )
    ).toEqual([
      {
        method: 'GET',
        url: 'https://site.test/login',
        beforeTest: true
      },
      { method: 'GET', url: 'https://site.test/api/poll' }
    ])
  })

  it('tells a call the recorded run never got an answer to from one that failed there', () => {
    expect(
      replayRequests(
        attempt([
          driver('open', 100, {
            destination: '',
            status: undefined,
            responseBody: undefined
          }),
          driver('failed', 110, {
            destination: '',
            status: undefined,
            error: 'net::ERR_FAILED',
            responseBody: undefined
          }),
          driver('left', 115, {
            destination: '',
            status: 0,
            error: 'net::ERR_ABORTED',
            responseBody: undefined
          }),
          driver('cut', 117, {
            destination: '',
            status: undefined,
            error: 'net::ERR_CONNECTION_ABORTED',
            responseBody: undefined
          }),
          driver('answered', 120, { destination: '' })
        ])
      ).map(({ unanswered, failed }) => ({ unanswered, failed }))
    ).toEqual([
      { unanswered: true, failed: undefined },
      { unanswered: undefined, failed: true },
      { unanswered: true, failed: undefined },
      { unanswered: undefined, failed: true },
      { unanswered: undefined, failed: undefined }
    ])
  })

  it('marks page loads and fetch/XHR calls by their destination, whether or not a body was kept', () => {
    expect(
      replayRequests(
        attempt([
          driver('page', 100, {
            url: 'https://site.test/report?format=html',
            destination: 'document',
            responseBody: undefined
          }),
          driver('frame', 110, {
            destination: 'iframe',
            responseBody: undefined
          }),
          driver('call', 120, { destination: '', responseBody: undefined }),
          driver('script', 130, {
            destination: 'script',
            responseBody: undefined
          }),
          driver('old', 140, { responseBody: undefined })
        ])
      ).map(({ pageLoad, call }) => ({ pageLoad, call }))
    ).toEqual([
      { pageLoad: true, call: undefined },
      { pageLoad: true, call: undefined },
      { pageLoad: undefined, call: true },
      { pageLoad: undefined, call: undefined },
      { pageLoad: undefined, call: undefined }
    ])
  })
})
