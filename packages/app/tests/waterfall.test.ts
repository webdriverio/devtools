import { describe, expect, it } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'
import {
  networkWindow,
  waterfallBar
} from '../src/components/workbench/network/waterfall.js'

function req(partial: Partial<NetworkRequest>): NetworkRequest {
  return {
    id: 'x',
    url: 'https://example.com',
    method: 'GET',
    timestamp: 1000,
    startTime: 0,
    type: 'xhr',
    ...partial
  } as NetworkRequest
}

describe('networkWindow', () => {
  it('runs from the first request to the end of the last one', () => {
    expect(
      networkWindow([
        req({ timestamp: 1500, time: 100 }),
        req({ timestamp: 1000, time: 400 }),
        req({ timestamp: 1700, startTime: 5, endTime: 255 })
      ])
    ).toEqual({ start: 1000, duration: 950 })
  })

  it('places a request by its wall time when the driver stamped one', () => {
    expect(
      networkWindow([
        req({ timestamp: 1200, wallTime: 1100, time: 50 }),
        req({ timestamp: 1000, time: 10 })
      ])
    ).toEqual({ start: 1000, duration: 150 })
  })

  it('has no length without a timed request', () => {
    expect(networkWindow([]).duration).toBe(0)
    expect(networkWindow([req({})]).duration).toBe(0)
  })
})

describe('waterfallBar', () => {
  const scale = { start: 1000, duration: 1000 }

  it('starts a bar when its request started, as wide as it took', () => {
    expect(waterfallBar(req({ timestamp: 1250, time: 500 }), scale)).toEqual({
      offset: 25,
      width: 50
    })
  })

  it('keeps a quick last request visible inside the column', () => {
    expect(waterfallBar(req({ timestamp: 1999, time: 1 }), scale)).toEqual({
      offset: 98,
      width: 2
    })
  })

  it('draws none for a request in flight or never timed', () => {
    expect(waterfallBar(req({}), scale).width).toBe(0)
    expect(waterfallBar(req({ time: 0 }), scale).width).toBe(0)
  })
})
