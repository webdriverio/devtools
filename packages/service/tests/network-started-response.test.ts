import { describe, it, expect, vi } from 'vitest'
import { BidiNetworkEvents, buildBidiSinks } from '@wdio/devtools-core'
import { SessionCapturer } from '../src/session.js'

vi.mock('ws')
vi.mock('node:fs/promises')

/** What the BiDi listeners feed: core's rows, landing in this capturer. */
const networkOf = (capturer: SessionCapturer) =>
  new BidiNetworkEvents(buildBidiSinks(capturer), () => {})

const scriptRequest = {
  request: {
    request: 'S1',
    url: 'https://site.test/app.v2.js',
    method: 'GET',
    headers: [],
    timings: { timeOrigin: 1000 }
  }
}
const scriptNotFound = {
  request: { request: 'S1', url: 'https://site.test/app.v2.js' },
  timestamp: 2,
  response: {
    status: 404,
    statusText: 'Not Found',
    mimeType: 'text/plain',
    headers: [
      { name: 'Content-Type', value: { type: 'string', value: 'text/plain' } }
    ]
  }
}

describe('SessionCapturer: a request answered and then given up on', () => {
  it('records a 404 script Chrome stopped loading as 404', () => {
    const capturer = new SessionCapturer()
    const network = networkOf(capturer)
    // Chrome 158 delivered responseStarted before the request's beforeRequestSent.
    network.responseStarted(scriptNotFound)
    network.requestSent(scriptRequest)
    network.fetchError({
      request: { request: 'S1' },
      errorText: 'net::ERR_ABORTED'
    })
    expect(capturer.networkRequests).toHaveLength(1)
    expect(capturer.networkRequests[0]).toMatchObject({
      status: 404,
      statusText: 'Not Found',
      error: 'net::ERR_ABORTED',
      responseHeaders: { 'content-type': 'text/plain' }
    })
  })

  it('keeps a slow download’s answer while hundreds of other responses finish', () => {
    const capturer = new SessionCapturer()
    const network = networkOf(capturer)
    network.requestSent(scriptRequest)
    network.responseStarted({
      request: { request: 'S1' },
      response: { status: 200, statusText: 'OK', headers: [] }
    })
    for (let i = 0; i < 300; i++) {
      const done = {
        request: { request: `R${i}` },
        response: { status: 200, headers: [] },
        timestamp: 3
      }
      network.responseStarted(done)
      network.responseCompleted(done)
    }
    network.fetchError({
      request: { request: 'S1' },
      errorText: 'net::ERR_ABORTED'
    })
    expect(capturer.networkRequests.at(-1)).toMatchObject({
      url: 'https://site.test/app.v2.js',
      status: 200,
      statusText: 'OK',
      error: 'net::ERR_ABORTED'
    })
  })

  it('records a request blocked before any answer as status 0, typed by its URL', () => {
    const capturer = new SessionCapturer()
    const network = networkOf(capturer)
    network.requestSent(scriptRequest)
    network.fetchError({
      request: { request: 'S1' },
      errorText: 'net::ERR_BLOCKED_BY_CLIENT'
    })
    expect(capturer.networkRequests[0]).toMatchObject({
      status: 0,
      statusText: 'net::ERR_BLOCKED_BY_CLIENT',
      type: 'script'
    })
  })
})
