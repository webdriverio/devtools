import { describe, it, expect } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'
import { networkRequestToHar } from '../src/trace-har.js'
import { harToNetworkRequest } from '../src/trace-reader-utils.js'
import type { HarSnapshot } from '../src/trace-reader-types.js'

const cancelled: NetworkRequest = {
  id: 'r1',
  url: 'https://app.test/static/app.v2.js',
  method: 'GET',
  status: 200,
  statusText: 'OK',
  error: 'net::ERR_ABORTED',
  timestamp: 1_700_000_000_000,
  startTime: 10,
  endTime: 60,
  time: 50,
  type: 'script'
}

describe('harToNetworkRequest: a request the browser gave up on', () => {
  it('reads back the error a request answered and then cancelled closed with', () => {
    const { snapshot } = networkRequestToHar(cancelled)
    const request = harToNetworkRequest(snapshot as HarSnapshot, 0)
    expect(request).toMatchObject({
      status: 200,
      error: 'net::ERR_ABORTED'
    })
  })

  it('reads no error for a request that completed', () => {
    const { snapshot } = networkRequestToHar({ ...cancelled, error: undefined })
    const request = harToNetworkRequest(snapshot as HarSnapshot, 0)
    expect(request.error).toBeUndefined()
  })

  it('reads the failure text a zip from another writer carries', () => {
    const request = harToNetworkRequest(
      {
        startedDateTime: new Date(1_700_000_000_000).toISOString(),
        time: 5,
        request: { method: 'GET', url: 'https://app.test/beacon', headers: [] },
        response: {
          status: -1,
          statusText: '',
          _failureText: 'net::ERR_BLOCKED_BY_CLIENT'
        }
      },
      0
    )
    expect(request.error).toBe('net::ERR_BLOCKED_BY_CLIENT')
  })
})

describe('harToNetworkRequest: a request still waiting when the trace was written', () => {
  const waiting: NetworkRequest = {
    id: 'r2',
    url: 'https://app.test/api/orders',
    method: 'GET',
    timestamp: 1_700_000_000_000,
    startTime: 10,
    type: 'fetch'
  }

  it('reads back with no status and no duration, not as a failure', () => {
    const { snapshot } = networkRequestToHar(waiting)
    const request = harToNetworkRequest(snapshot as HarSnapshot, 0)
    expect(request).toMatchObject({
      url: 'https://app.test/api/orders',
      method: 'GET',
      timestamp: 1_700_000_000_000
    })
    expect(request.status).toBeUndefined()
    expect(request.error).toBeUndefined()
    expect(request.time).toBeUndefined()
    expect(request.response).toBeUndefined()
  })

  it('marks it in flight in the zip, and nothing that was answered or failed', () => {
    expect(networkRequestToHar(waiting).snapshot._inFlight).toBe(true)
    expect(
      networkRequestToHar({ ...waiting, status: 0, error: 'net::ERR_FAILED' })
        .snapshot
    ).not.toHaveProperty('_inFlight')
    expect(
      networkRequestToHar({ ...waiting, status: 200 }).snapshot
    ).not.toHaveProperty('_inFlight')
  })

  // A writer before `_failureText` stored a failed request as status 0 alone.
  it('reads an older writer’s status 0 with no failure text as failed, not in flight', () => {
    const request = harToNetworkRequest(
      {
        startedDateTime: new Date(1_700_000_000_000).toISOString(),
        time: 3,
        request: {
          method: 'POST',
          url: 'https://app.test/beacon',
          headers: []
        },
        response: { status: 0, statusText: 'net::ERR_BLOCKED_BY_CLIENT' }
      },
      0
    )
    expect(request.status).toBe(0)
    expect(request.time).toBe(3)
  })

  it('still reads a transport failure as status 0 with its error', () => {
    const { snapshot } = networkRequestToHar({
      ...waiting,
      status: 0,
      error: 'net::ERR_CONNECTION_REFUSED',
      endTime: 30,
      time: 20
    })
    expect(harToNetworkRequest(snapshot as HarSnapshot, 0)).toMatchObject({
      status: 0,
      error: 'net::ERR_CONNECTION_REFUSED',
      time: 20
    })
  })
})

describe('harToNetworkRequest: a request a replayed rerun answered', () => {
  it('reads back that the recording answered it', () => {
    const { snapshot } = networkRequestToHar({
      ...cancelled,
      error: undefined,
      replayed: true
    })
    expect(harToNetworkRequest(snapshot as HarSnapshot, 0).replayed).toBe(true)
  })

  it('reads no mark for a request that reached the server', () => {
    const { snapshot } = networkRequestToHar({ ...cancelled, error: undefined })
    expect(snapshot).not.toHaveProperty('_replayed')
    expect(
      harToNetworkRequest(snapshot as HarSnapshot, 0).replayed
    ).toBeUndefined()
  })
})
