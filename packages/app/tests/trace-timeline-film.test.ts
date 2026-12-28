import { describe, expect, it } from 'vitest'
import type {
  CommandLog,
  TraceActionChild,
  TracePlayerFrame
} from '@wdio/devtools-shared'

import {
  filmClips,
  timeAxis,
  topGroups
} from '../src/components/browser/trace-timeline-utils.js'

const frame = (timestamp: number, entry: string) =>
  ({ timestamp, entry }) as TracePlayerFrame
const endsAt = (timestamp: number) =>
  ({ command: 'click', args: [], timestamp }) as CommandLog

/** Each clip as `picture from-to`, in ms of a second-long recording. */
const drawn = (frames: TracePlayerFrame[], cells: number, start = 0) =>
  filmClips(
    timeAxis([{ ...endsAt(start + 1000), startTime: start }], frames),
    cells
  ).map(
    ({ from, to, frame: shown }) =>
      `${shown?.entry ?? '-'} ${Math.round(from * 1000)}-${Math.round(to * 1000)}`
  )

describe('filmClips', () => {
  it('starts a clip exactly where the page changed', () => {
    expect(
      drawn([frame(0, 'a'), frame(330, 'b'), frame(700, 'c')], 10)
    ).toEqual(['a 0-330', 'b 330-700', 'c 700-1000'])
  })

  it('draws a page captured several times over once', () => {
    expect(
      drawn([frame(0, 'a'), frame(300, 'a'), frame(600, 'b')], 10)
    ).toEqual(['a 0-600', 'b 600-1000'])
  })

  it('leaves each picture its room, then shows what the page is by then', () => {
    const quick = [frame(0, 'a'), frame(50, 'b'), frame(90, 'c')]
    expect(drawn(quick, 5)).toEqual(['a 0-200', 'c 200-1000'])
  })

  it('never draws more clips than there is room for', () => {
    const many = Array.from({ length: 400 }, (_, i) => frame(i * 2, `f${i}`))
    expect(drawn(many, 12).length).toBeLessThanOrEqual(13)
  })

  it('shows nothing before the first capture', () => {
    expect(drawn([frame(240, 'a')], 5)).toEqual(['- 0-240', 'a 240-1000'])
  })

  it('ends on the last page captured, even in the last instant', () => {
    expect(drawn([frame(0, 'a'), frame(1000, 'b')], 5)).toEqual([
      'a 0-800',
      'b 800-1000'
    ])
    expect(
      drawn([frame(0, 'a'), frame(900, 'b'), frame(1000, 'c')], 5)
    ).toEqual(['a 0-900', 'c 900-1000'])
  })

  it('is one empty clip when nothing was captured', () => {
    expect(drawn([], 5)).toEqual(['- 0-1000'])
  })
})

describe('topGroups', () => {
  const group = (title: string, children: TraceActionChild[] = []) => ({
    group: { callId: title, title, startTime: 0, endTime: 1, children }
  })

  it('names the tests of a trace that holds several, under their suite', () => {
    const suite = group('suite', [group('one'), group('two')])
    expect(topGroups([suite]).map(({ title }) => title)).toEqual(['one', 'two'])
  })

  it('names none for a trace of one test', () => {
    expect(topGroups([group('suite', [group('one')])])).toEqual([])
    expect(topGroups()).toEqual([])
  })
})
