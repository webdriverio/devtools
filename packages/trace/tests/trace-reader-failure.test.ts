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
