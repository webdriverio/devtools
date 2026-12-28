import { describe, it, expect } from 'vitest'
import {
  formatTickLabel,
  tickStep,
  timeAxis
} from '../src/components/browser/trace-timeline-utils.js'

describe('tickStep', () => {
  it('picks the smallest step yielding at most the target tick count', () => {
    expect(tickStep(10_000)).toBe(1_000)
    expect(tickStep(78_460)).toBe(10_000)
    expect(tickStep(1_200)).toBe(100)
  })

  it('caps at the largest step for very long traces', () => {
    expect(tickStep(3 * 60 * 60 * 1000)).toBe(600_000)
  })
})

describe('formatTickLabel', () => {
  it('formats sub-second ticks as milliseconds', () => {
    expect(formatTickLabel(500)).toBe('500ms')
  })

  it('formats seconds with one decimal', () => {
    expect(formatTickLabel(1_000)).toBe('1.0s')
    expect(formatTickLabel(3_500)).toBe('3.5s')
  })

  it('formats minutes as m:ss', () => {
    expect(formatTickLabel(75_000)).toBe('1:15')
    expect(formatTickLabel(60_000)).toBe('1:00')
  })
})

describe('timeAxis', () => {
  const at = (timestamp: number, startTime?: number) =>
    ({ command: 'click', args: [], timestamp, startTime }) as never

  it('spans from the first action or frame to the last, actions in time order', () => {
    const axis = timeAxis([at(900), at(500, 450)], [
      { timestamp: 400 },
      { timestamp: 700 }
    ] as never)
    expect(axis.sorted.map(({ timestamp }) => timestamp)).toEqual([500, 900])
    expect(axis).toMatchObject({ start: 400, duration: 500 })
  })

  it('starts where the first action started when there are no frames', () => {
    expect(timeAxis([at(500, 450)], [])).toMatchObject({
      start: 450,
      duration: 50
    })
  })

  it('has a length even with nothing on it', () => {
    expect(timeAxis([], [])).toMatchObject({ start: 0, duration: 1 })
  })
})
