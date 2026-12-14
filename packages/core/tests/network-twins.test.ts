import { describe, it, expect } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'

import { NetworkTwinLinker } from '../src/network-twins.js'

const driver = (id: string, wallTime: number): NetworkRequest => ({
  id,
  url: 'https://site.test/api/poll',
  method: 'GET',
  type: 'fetch',
  timestamp: wallTime + 1,
  startTime: wallTime,
  wallTime
})
const page = (id: string, timestamp: number, body: string): NetworkRequest => ({
  id,
  url: '/api/poll',
  method: 'GET',
  type: 'fetch',
  timestamp,
  startTime: 5,
  endTime: 9,
  responseBody: body
})

describe('NetworkTwinLinker', () => {
  it('folds a page row into the unpaired driver row nearest its start, never one already paired', () => {
    const linker = new NetworkTwinLinker()
    linker.resolveDriver(driver('b1', 1000))
    linker.resolveDriver(driver('b2', 1300))
    expect(linker.resolvePage(page('p1', 1290, 'one'), true)).toMatchObject([
      { id: 'b2', responseBody: 'one' }
    ])
    expect(linker.resolvePage(page('p2', 1290, 'two'), true)).toMatchObject([
      { id: 'b1', responseBody: 'two' }
    ])
  })

  it('re-applies the bodies each time the driver row is re-sent', () => {
    const linker = new NetworkTwinLinker()
    linker.resolveDriver(driver('b1', 1000))
    linker.resolvePage(page('p1', 1000, 'body'), true)
    expect(
      linker.resolveDriver({ ...driver('b1', 1000), status: 200 })
    ).toMatchObject([{ id: 'b1', status: 200, responseBody: 'body' }])
  })

  it('lists a driver row under the page row listed before it', () => {
    const linker = new NetworkTwinLinker()
    expect(linker.resolvePage(page('p1', 1000, 'body'), true)).toMatchObject([
      { id: 'p1' }
    ])
    expect(linker.resolveDriver(driver('b1', 1001))).toMatchObject([
      { id: 'p1', wallTime: 1001, responseBody: 'body' }
    ])
    expect(linker.resolveDriver(driver('b2', 1001))).toMatchObject([
      { id: 'b2' }
    ])
  })

  it('holds a page row it may not list, and gives its bodies to the driver row under the driver id', () => {
    const linker = new NetworkTwinLinker()
    expect(linker.resolvePage(page('p1', 1000, 'body'), false)).toEqual([])
    expect(linker.resolveDriver(driver('b1', 1001))).toMatchObject([
      { id: 'b1', responseBody: 'body' }
    ])
  })
})

describe('NetworkTwinLinker with a redirected call', () => {
  const sent: NetworkRequest = {
    id: 'R1',
    url: 'https://site.test/form',
    method: 'POST',
    type: 'fetch',
    timestamp: 5000,
    startTime: 1000,
    wallTime: 1000
  }
  const redirected: NetworkRequest = {
    ...sent,
    status: 302,
    responseHeaders: { location: '/done' }
  }
  const landed: NetworkRequest = {
    id: 'R1#1',
    url: 'https://site.test/done',
    method: 'GET',
    type: 'fetch',
    status: 200,
    timestamp: 5040,
    startTime: 1040,
    wallTime: 1040
  }
  const call: NetworkRequest = {
    id: 'p1',
    url: '/form',
    method: 'POST',
    type: 'fetch',
    status: 200,
    timestamp: 1000,
    startTime: 5,
    requestBody: 'name=a',
    responseBody: 'landed page'
  }
  const bodiesOf = (rows: NetworkRequest[]) =>
    rows.map((row) => [row.id, row.requestBody, row.responseBody])

  it('gives the request body to the hop it was sent as and the response body to the hop that answered', () => {
    const linker = new NetworkTwinLinker()
    linker.resolveDriver(redirected)
    linker.resolveDriver(landed)
    expect(bodiesOf(linker.resolvePage(call, false))).toEqual([
      ['R1', 'name=a', undefined],
      ['R1#1', undefined, 'landed page']
    ])
  })

  it('moves the response body on when the redirect and its next hop arrive after the fold', () => {
    const linker = new NetworkTwinLinker()
    linker.resolveDriver(sent)
    expect(bodiesOf(linker.resolvePage(call, false))).toEqual([
      ['R1', 'name=a', 'landed page']
    ])
    expect(bodiesOf(linker.resolveDriver(redirected))).toEqual([
      ['R1', 'name=a', 'landed page']
    ])
    expect(bodiesOf(linker.resolveDriver(landed))).toEqual([
      ['R1', 'name=a', undefined],
      ['R1#1', undefined, 'landed page']
    ])
    expect(bodiesOf(linker.resolveDriver({ ...landed, size: 12 }))).toEqual([
      ['R1#1', undefined, 'landed page']
    ])
  })

  it('follows a chain of redirects to its last hop, whichever order the driver lists them in', () => {
    const middle: NetworkRequest = {
      ...landed,
      id: 'R1#1',
      url: 'https://site.test/next',
      status: 301,
      responseHeaders: { Location: 'https://site.test/done' }
    }
    const last: NetworkRequest = { ...landed, id: 'R1#2', wallTime: 1080 }
    const linker = new NetworkTwinLinker()
    linker.resolveDriver({
      ...redirected,
      responseHeaders: { location: '/next' }
    })
    linker.resolvePage(call, false)
    linker.resolveDriver(last)
    expect(bodiesOf(linker.resolveDriver(middle))).toEqual([
      ['R1', 'name=a', undefined],
      ['R1#1', undefined, undefined],
      ['R1#2', undefined, 'landed page']
    ])
  })

  it('gives each of two calls redirected to one URL its own hop, by when each redirect was answered', () => {
    const answeredAt = (
      row: NetworkRequest,
      id: string,
      wallTime: number,
      endTime: number
    ) => ({ ...row, id, wallTime, startTime: wallTime, endTime })
    const linker = new NetworkTwinLinker()
    linker.resolveDriver(answeredAt(redirected, 'A', 1000, 1030))
    linker.resolveDriver(answeredAt(redirected, 'B', 1005, 1060))
    linker.resolvePage(call, false)
    linker.resolvePage(
      {
        ...call,
        id: 'p2',
        timestamp: 1005,
        requestBody: 'name=b',
        responseBody: 'landed b'
      },
      false
    )
    expect(
      bodiesOf(linker.resolveDriver({ ...landed, id: 'A#1', wallTime: 1031 }))
    ).toEqual([
      ['A', 'name=a', undefined],
      ['A#1', undefined, 'landed page']
    ])
    expect(
      bodiesOf(linker.resolveDriver({ ...landed, id: 'B#1', wallTime: 1061 }))
    ).toEqual([
      ['B', 'name=b', undefined],
      ['B#1', undefined, 'landed b']
    ])
  })

  it('sends the request body on to the next hop of a 307', () => {
    const linker = new NetworkTwinLinker()
    linker.resolveDriver({ ...redirected, status: 307 })
    linker.resolveDriver({ ...landed, method: 'POST' })
    expect(bodiesOf(linker.resolvePage(call, false))).toEqual([
      ['R1', 'name=a', undefined],
      ['R1#1', 'name=a', 'landed page']
    ])
  })

  it('leaves a request to the redirect target sent long after its answer alone', () => {
    const linker = new NetworkTwinLinker()
    linker.resolveDriver(redirected)
    linker.resolvePage(call, false)
    expect(
      bodiesOf(linker.resolveDriver({ ...landed, wallTime: 5000 }))
    ).toEqual([['R1#1', undefined, undefined]])
  })

  it('leaves a later request to the redirect target alone when it started before the redirect', () => {
    const linker = new NetworkTwinLinker()
    linker.resolveDriver({ ...landed, id: 'other', wallTime: 900 })
    linker.resolveDriver(redirected)
    expect(bodiesOf(linker.resolvePage(call, false))).toEqual([
      ['R1', 'name=a', 'landed page']
    ])
  })
})
