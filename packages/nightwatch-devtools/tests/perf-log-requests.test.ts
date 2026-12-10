import { describe, expect, it } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'

import { PerfLogRequests } from '../src/helpers/perf-log-requests.js'
import { takeLoadsTheLogListed } from '../src/helpers/perfLogs.js'

const URL = 'https://site.test/api/orders'

const event = (method: string, params: object, timestamp = 1_000) => ({
  level: 'INFO',
  message: JSON.stringify({ message: { method, params } }),
  timestamp
})
const sent = (requestId = 'R1', url = URL) =>
  event('Network.requestWillBeSent', {
    requestId,
    request: { url, method: 'GET' },
    timestamp: 1,
    wallTime: 1
  })
const answered = (requestId = 'R1') => [
  event('Network.responseReceived', {
    requestId,
    response: { status: 200, statusText: 'OK', headers: {} },
    timestamp: 2
  }),
  event('Network.loadingFinished', {
    requestId,
    encodedDataLength: 10,
    timestamp: 2
  })
]

describe('PerfLogRequests', () => {
  it('lists a request still open at the end of a read once, with no answer', () => {
    const requests = new PerfLogRequests()

    const first = requests.read([sent()])
    const second = requests.read([])

    expect(first.finished).toEqual([])
    expect(first.opened).toHaveLength(1)
    expect(first.opened[0]).toMatchObject({ url: URL, method: 'GET' })
    expect(first.opened[0].status).toBeUndefined()
    expect(second.opened).toEqual([])
    expect(requests.openLoads()).toEqual([
      { id: first.opened[0].id, url: URL, timestamp: 1_000 }
    ])
  })

  it('completes the open row under its id when a later read sees the answer', () => {
    const requests = new PerfLogRequests()
    const { opened } = requests.read([sent()])

    const later = requests.read(answered())

    expect(later.finished).toEqual([])
    expect(later.completed).toHaveLength(1)
    expect(later.completed[0]).toMatchObject({
      id: opened[0].id,
      url: URL,
      status: 200,
      size: 10
    })
    // The page reports the load at its next drain, and that row is not listed again.
    expect(later.unreported).toEqual([{ url: URL, timestamp: 1_000 }])
    expect(requests.openLoads()).toEqual([])
  })

  it('leaves a request that starts and finishes in one read to the usual path', () => {
    const requests = new PerfLogRequests()

    const read = requests.read([sent(), ...answered()])

    expect(read.finished).toHaveLength(1)
    expect(read.completed).toEqual([])
    expect(read.opened).toEqual([])
  })

  it('lays the answer over the page row the drain took, keeping its clock and phases', () => {
    const requests = new PerfLogRequests()
    const { opened } = requests.read([sent()])
    const pageRow: NetworkRequest = {
      id: 'rt-1',
      url: URL,
      method: 'GET',
      type: 'fetch',
      timestamp: 1_005,
      startTime: 40,
      time: 25_000,
      source: 'resource-timing'
    }
    const { payload, taken } = takeLoadsTheLogListed(
      { networkRequests: [pageRow] },
      requests.openLoads()
    )
    requests.holdPageRows(requests.openLoads(), taken)

    const { completed, unreported } = requests.read(answered())

    expect(payload.networkRequests).toEqual([])
    expect(unreported).toEqual([])
    expect(completed[0]).toMatchObject({
      id: opened[0].id,
      timestamp: 1_005,
      time: 25_000,
      status: 200
    })
    expect(completed[0].source).toBeUndefined()
  })

  it('closes an open row as failed when the browser gives up on it', () => {
    const requests = new PerfLogRequests()
    requests.read([sent()])

    const { completed } = requests.read([
      event('Network.loadingFailed', {
        requestId: 'R1',
        errorText: 'net::ERR_ABORTED',
        timestamp: 3
      })
    ])

    expect(completed[0]).toMatchObject({
      url: URL,
      error: 'net::ERR_ABORTED',
      type: 'other'
    })
  })

  it('forgets every open request when the session is replaced', () => {
    const requests = new PerfLogRequests()
    requests.read([sent()])

    requests.reset()

    expect(requests.openLoads()).toEqual([])
    expect(requests.read(answered()).completed).toEqual([])
  })
})
