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
    expect(linker.resolvePage(page('p1', 1290, 'one'), true)).toMatchObject({
      id: 'b2',
      responseBody: 'one'
    })
    expect(linker.resolvePage(page('p2', 1290, 'two'), true)).toMatchObject({
      id: 'b1',
      responseBody: 'two'
    })
  })

  it('re-applies the bodies each time the driver row is re-sent', () => {
    const linker = new NetworkTwinLinker()
    linker.resolveDriver(driver('b1', 1000))
    linker.resolvePage(page('p1', 1000, 'body'), true)
    expect(
      linker.resolveDriver({ ...driver('b1', 1000), status: 200 })
    ).toMatchObject({ id: 'b1', status: 200, responseBody: 'body' })
  })

  it('lists a driver row under the page row listed before it', () => {
    const linker = new NetworkTwinLinker()
    expect(linker.resolvePage(page('p1', 1000, 'body'), true)).toMatchObject({
      id: 'p1'
    })
    expect(linker.resolveDriver(driver('b1', 1001))).toMatchObject({
      id: 'p1',
      wallTime: 1001,
      responseBody: 'body'
    })
    expect(linker.resolveDriver(driver('b2', 1001))).toMatchObject({
      id: 'b2'
    })
  })

  it('holds a page row it may not list, and gives its bodies to the driver row under the driver id', () => {
    const linker = new NetworkTwinLinker()
    expect(linker.resolvePage(page('p1', 1000, 'body'), false)).toBeUndefined()
    expect(linker.resolveDriver(driver('b1', 1001))).toMatchObject({
      id: 'b1',
      responseBody: 'body'
    })
  })
})
