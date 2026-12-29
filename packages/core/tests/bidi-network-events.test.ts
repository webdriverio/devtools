import { describe, expect, it } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'

import type { BidiHandlerSinks } from '../src/bidi.js'
import { BidiNetworkEvents } from '../src/bidi-network-events.js'

function recordingSinks() {
  const rows = new Map<string, NetworkRequest>()
  const sinks: BidiHandlerSinks = {
    pushConsoleLog: () => {},
    pushNetworkRequest: (entry) => rows.set(entry.id, entry),
    replaceNetworkRequest: (id, entry) => rows.set(id, entry)
  }
  return { rows, sinks }
}

const sent = { request: { request: 'R1', url: 'https://site.test/app.js' } }
const started = {
  request: { request: 'R1' },
  response: { status: 404, statusText: 'Not Found', headers: [] }
}
const completed = {
  request: { request: 'R1' },
  response: { status: 404, statusText: 'Not Found', headers: [] },
  timestamp: 5
}
const failed = { request: { request: 'R1' }, errorText: 'net::ERR_ABORTED' }

describe('BidiNetworkEvents', () => {
  it('lists a request when it is sent and closes that row in place on its answer', () => {
    const { rows, sinks } = recordingSinks()
    const events = new BidiNetworkEvents(sinks, () => {})

    events.requestSent(sent)
    const listed = rows.get('R1')
    events.responseCompleted(completed)

    expect(listed?.status).toBeUndefined()
    expect([...rows.keys()]).toEqual(['R1'])
    expect(rows.get('R1')).toMatchObject({ status: 404 })
  })

  it('times a cache hit by its own events, not by the fetch that filled the cache', () => {
    const { rows, sinks } = recordingSinks()
    const events = new BidiNetworkEvents(sinks, () => {})
    const fillingFetch = { requestTime: 0, responseEnd: 891 }

    events.requestSent({ ...sent, timestamp: 1_000 })
    events.responseCompleted({
      request: { request: 'R1', timings: fillingFetch },
      response: { status: 200, headers: [], fromCache: true },
      timestamp: 1_003
    })

    expect(rows.get('R1')).toMatchObject({ time: 3, endTime: 1_003 })
  })

  it('keeps a measured size of 0 bytes', () => {
    const { rows, sinks } = recordingSinks()
    const events = new BidiNetworkEvents(sinks, () => {})

    events.requestSent(sent)
    events.responseCompleted({
      request: { request: 'R1' },
      response: { status: 204, headers: [], bytesReceived: 0 },
      timestamp: 5
    })

    expect(rows.get('R1')?.size).toBe(0)
  })

  it("keeps a hop's started answer for a failure after it", () => {
    const { rows, sinks } = recordingSinks()
    const events = new BidiNetworkEvents(sinks, () => {})

    events.requestSent(sent)
    events.responseStarted(started)
    events.fetchError(failed)

    expect(rows.get('R1')).toMatchObject({
      status: 404,
      error: 'net::ERR_ABORTED'
    })
  })

  it('frees the started answer once the hop completes, and closeAnswered alone leaves it', () => {
    const closedOnly = recordingSinks()
    const kept = new BidiNetworkEvents(closedOnly.sinks, () => {})
    kept.requestSent(sent)
    kept.responseStarted(started)
    kept.closeAnswered(completed)
    kept.fetchError(failed)

    const completedSinks = recordingSinks()
    const freed = new BidiNetworkEvents(completedSinks.sinks, () => {})
    freed.requestSent(sent)
    freed.responseStarted(started)
    freed.responseCompleted(completed)
    freed.fetchError(failed)

    expect(closedOnly.rows.get('R1')?.status).toBe(404)
    expect(completedSinks.rows.get('R1')?.status).toBe(0)
  })

  it("gives an open fetch or XHR its started answer's status, so a stream that never completes reads as answered", () => {
    const { rows, sinks } = recordingSinks()
    const events = new BidiNetworkEvents(sinks, () => {})
    const call = {
      request: {
        request: 'R2',
        url: 'https://site.test/stream',
        destination: ''
      }
    }
    const callStarted = {
      request: { request: 'R2' },
      response: {
        status: 200,
        statusText: 'OK',
        headers: [
          {
            name: 'content-type',
            value: { type: 'string', value: 'application/json' }
          }
        ],
        mimeType: 'application/json'
      }
    }

    const early = {
      request: {
        request: 'R3',
        url: 'https://site.test/events',
        destination: ''
      }
    }
    const earlyStarted = {
      request: { request: 'R3' },
      response: { status: 200, statusText: 'OK', headers: [] }
    }

    events.requestSent(call)
    events.responseStarted(callStarted)
    events.requestSent(sent)
    events.responseStarted(started)
    // Chrome can deliver a hop's responseStarted before its request.
    events.responseStarted(earlyStarted)
    events.requestSent(early)

    // The page may never read the body, and Chrome then sends no completion.
    expect(rows.get('R2')).toMatchObject({
      status: 200,
      statusText: 'OK',
      responseHeaders: { 'content-type': 'application/json' },
      type: 'fetch'
    })
    expect(rows.get('R2')?.endTime).toBeUndefined()
    expect(rows.get('R3')).toMatchObject({ status: 200, statusText: 'OK' })
    expect(rows.get('R1')?.status).toBeUndefined()
  })
})
