import { describe, it, expect } from 'vitest'

import {
  networkRequestOverlaps,
  networkRequestWindow
} from '../src/network-window.js'

const T0 = 1_800_000_000_000

describe('networkRequestWindow', () => {
  it('places a page row by its epoch timestamp, not its performance.now() start', () => {
    expect(
      networkRequestWindow({
        timestamp: T0,
        startTime: 1234.5,
        endTime: 1334.5
      })
    ).toEqual({ start: T0, end: T0 + 100 })
  })

  it('starts a driver row at its wallTime, ahead of a timestamp stamped at response arrival', () => {
    expect(
      networkRequestWindow({
        timestamp: T0 + 400,
        wallTime: T0,
        startTime: T0,
        endTime: T0 + 400
      })
    ).toEqual({ start: T0, end: T0 + 400 })
  })

  it('leaves a request that has not finished open-ended', () => {
    expect(networkRequestWindow({ timestamp: T0, startTime: 50 })).toEqual({
      start: T0,
      end: Number.POSITIVE_INFINITY
    })
  })

  it('never ends before it starts', () => {
    expect(
      networkRequestWindow({ timestamp: 1000, startTime: 90, endTime: 80 })
    ).toEqual({ start: 1000, end: 1000 })
  })
})

describe('networkRequestOverlaps', () => {
  const window = { start: T0 + 200, end: T0 + 300 }
  const row = (start: number, duration?: number) => ({
    timestamp: T0 + start,
    startTime: 10,
    endTime: duration === undefined ? undefined : 10 + duration
  })

  it('keeps a request that started before the window and finished inside it', () => {
    expect(networkRequestOverlaps(row(150, 100), window)).toBe(true)
  })

  it('keeps a request that started before the window and never finished', () => {
    expect(networkRequestOverlaps(row(100), window)).toBe(true)
  })

  it('drops requests wholly before or after the window', () => {
    expect(networkRequestOverlaps(row(100, 50), window)).toBe(false)
    expect(networkRequestOverlaps(row(301, 5), window)).toBe(false)
  })
})
