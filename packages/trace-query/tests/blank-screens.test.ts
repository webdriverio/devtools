import {
  imageBytesDimensions,
  nearestFrame,
  type CommandLog,
  type TracePlayerData
} from '@wdio/devtools-shared'
import { nativeSnapshotFromPageSource } from '@wdio/devtools-trace/native-snapshot'
import { describe, expect, it, vi } from 'vitest'
import { imageEntryFor, unclaimedFrames } from '../src/action-image.js'
import {
  blankColor,
  blankGrid,
  traceBlankScreens
} from '../src/blank-screens.js'
import {
  BLANK_GRID_LONG_EDGE,
  MAX_BLANK_CHECK_IMAGES,
  MAX_BLANK_RUNS
} from '../src/constants.js'
import { traceSummary } from '../src/summary.js'
import type { BlankScreens, ReadPixelGrid, TraceHandle } from '../src/types.js'
import { ANDROID_SOURCE, pngHeader } from './page-state-traces.js'
import { openWritten } from './traces.js'

type Cell = [number, number, number]

const PORTRAIT = {
  width: BLANK_GRID_LONG_EDGE / 2,
  height: BLANK_GRID_LONG_EDGE
}
const LANDSCAPE = {
  width: BLANK_GRID_LONG_EDGE,
  height: BLANK_GRID_LONG_EDGE / 2
}
const GREY: Cell = [180, 180, 180]

/** A grid of one colour, with `paint` changing single cells by row and column. */
function grid(
  rgb: Cell,
  paint: Array<[row: number, column: number, rgb: Cell]> = [],
  size = PORTRAIT
): Uint8Array {
  const bytes = new Uint8Array(size.width * size.height * 3)
  for (let at = 0; at < size.width * size.height; at++) {
    bytes.set(rgb, at * 3)
  }
  for (const [row, column, cell] of paint) {
    bytes.set(cell, (row * size.width + column) * 3)
  }
  return bytes
}

describe('blankColor', () => {
  it('finds a black app screen under a drawn status bar and gesture bar', () => {
    const bars = [0, 1, 2, 46, 47].map((row): [number, number, Cell] => [
      row,
      5,
      GREY
    ])
    expect(blankColor(grid([0, 0, 0], bars), PORTRAIT)).toEqual([0, 0, 0])
  })

  it('leaves out the navigation bar a landscape phone draws along its side', () => {
    const bar = [0, 5, 10, 20].map((row): [number, number, Cell] => [
      row,
      47,
      GREY
    ])
    expect(blankColor(grid([0, 0, 0], bar, LANDSCAPE), LANDSCAPE)).toEqual([
      0, 0, 0
    ])
  })

  it('keeps a sparse page with one line of text from reading as blank', () => {
    const text: [number, number, Cell] = [10, 3, [246, 246, 246]]
    expect(blankColor(grid([255, 255, 255], [text]), PORTRAIT)).toBeUndefined()
  })

  it('reports the median colour, whatever order the noisy cells come in', () => {
    const noise = [12, 20, 30].map((row): [number, number, Cell] => [
      row,
      7,
      [3, 1, 2]
    ])
    expect(blankColor(grid([0, 0, 0], noise), PORTRAIT)).toEqual([0, 0, 0])
  })

  it('refuses a grid whose bytes do not match its size', () => {
    expect(() => blankColor(new Uint8Array(9), PORTRAIT)).toThrow(/RGB bytes/)
  })
})

describe('blankGrid', () => {
  it('lays the long side of the grid along the long side of the image', () => {
    expect(blankGrid({ width: 1080, height: 2424 })).toEqual(PORTRAIT)
    expect(blankGrid({ width: 1280, height: 720 })).toEqual(LANDSCAPE)
  })
})

const tap = (at: number): CommandLog => ({
  command: 'click',
  args: ['~start'],
  startTime: at - 100,
  timestamp: at
})

/** A native trace with one tap per capture, each capture's screenshot a PNG header `height` pixels tall and `width` wide. */
function openTaps(heights: number[], width = 1080): Promise<TraceHandle> {
  const { snapshotText } = nativeSnapshotFromPageSource(
    ANDROID_SOURCE,
    'android'
  )!
  const times = heights.map((_, i) => 1_000 * (i + 1))
  return openWritten({
    commands: times.map(tap),
    actionSnapshots: times.map((timestamp, i) => ({
      timestamp,
      command: 'click',
      screenshot: pngHeader(width, heights[i]!),
      snapshotText
    })),
    startTime: times[0]!
  })
}

/** Reads a screenshot as `colour` when its height is in `flat`, as a page with content otherwise; throws for `broken`. */
function readerBy(
  flat: number[],
  {
    broken = [],
    colour = () => [0, 0, 0]
  }: { broken?: number[]; colour?: (height: number) => Cell } = {}
): ReadPixelGrid {
  return async (image, size) => {
    const { height } = imageBytesDimensions(image)!
    if (broken.includes(height)) {
      throw new Error('cannot decode')
    }
    return flat.includes(height)
      ? grid(colour(height), [], size)
      : grid([255, 255, 255], [[10, 3, [0, 0, 0]]], size)
  }
}

const black = (from: string, to: string, actions: number) => ({
  from,
  to,
  actions,
  color: '#000000'
})

describe('traceBlankScreens', () => {
  it('reports each run of consecutive black screens by its first and last action', async () => {
    const trace = await openTaps([2400, 2401, 2402, 2403, 2404])
    expect(
      await traceBlankScreens(trace, readerBy([2401, 2402, 2404]))
    ).toEqual({
      checked: 5,
      blank: 3,
      runs: [black('call@2', 'call@3', 2), black('call@5', 'call@5', 1)]
    })
  })

  it('finds nothing blank in screens with content', async () => {
    const trace = await openTaps([2400, 2401, 2402])
    expect(await traceBlankScreens(trace, readerBy([]))).toEqual({
      checked: 3,
      blank: 0,
      runs: []
    })
  })

  it('keeps one run across frames whose colour differs by compression noise', async () => {
    const trace = await openTaps([2400, 2401, 2402])
    const noisy = readerBy([2400, 2401, 2402], {
      colour: (height) => (height === 2401 ? [2, 3, 1] : [0, 0, 0])
    })
    expect((await traceBlankScreens(trace, noisy)).runs).toEqual([
      black('call@1', 'call@3', 3)
    ])
  })

  it('says why a screenshot the decoder rejects went unchecked, without ending the run around it', async () => {
    const trace = await openTaps([2400, 2401, 2402, 2403])
    expect(
      await traceBlankScreens(
        trace,
        readerBy([2400, 2401, 2402, 2403], { broken: [2401] })
      )
    ).toEqual({
      checked: 3,
      blank: 3,
      runs: [black('call@1', 'call@4', 3)],
      unreadable: {
        actions: 1,
        reason: 'The image could not be decoded: cannot decode'
      }
    })
  })

  it('skips an image over the pixel limit without decoding it', async () => {
    const trace = await openTaps([6000], 10_000)
    const reader = vi.fn(readerBy([6000]))
    const result = await traceBlankScreens(trace, reader)
    expect(reader).not.toHaveBeenCalled()
    expect(result.unreadable?.reason).toMatch(/10000x6000 pixels, over the/)
  })

  it('lets a grid of the wrong size from the reader fail the query, as a bug in the reader', async () => {
    const trace = await openTaps([2400])
    await expect(
      traceBlankScreens(trace, async () => new Uint8Array(3))
    ).rejects.toThrow(/RGB bytes/)
  })

  it('lists the first runs and counts the rest', async () => {
    const heights = Array.from({ length: 12 }, (_, i) => 2400 + i)
    const trace = await openTaps(heights)
    const result = await traceBlankScreens(
      trace,
      readerBy(heights.filter((_, i) => i % 2 === 0))
    )
    expect(result.runs).toHaveLength(MAX_BLANK_RUNS)
    expect(result).toMatchObject({ blank: 6, omittedRuns: 1 })
  })

  it('spreads the checked images over a long trace, so its last action is checked', async () => {
    const heights = Array.from(
      { length: MAX_BLANK_CHECK_IMAGES + 50 },
      (_, i) => 2400 + i
    )
    const trace = await openTaps(heights)
    const result = await traceBlankScreens(trace, readerBy(heights))
    expect(result).toEqual({
      checked: MAX_BLANK_CHECK_IMAGES,
      blank: MAX_BLANK_CHECK_IMAGES,
      unchecked: 50,
      runs: [black('call@1', `call@${heights.length}`, MAX_BLANK_CHECK_IMAGES)]
    })
  })

  it('decodes each image once, however many actions show it', async () => {
    const { snapshotText } = nativeSnapshotFromPageSource(
      ANDROID_SOURCE,
      'android'
    )!
    const trace = await openWritten({
      commands: [tap(1_000), tap(2_000), tap(3_000)],
      actionSnapshots: [
        {
          timestamp: 1_000,
          command: 'click',
          screenshot: pngHeader(1080, 2400),
          snapshotText
        }
      ],
      startTime: 1_000
    })
    const reader = vi.fn(readerBy([2400]))
    expect(await traceBlankScreens(trace, reader)).toMatchObject({
      checked: 3,
      blank: 3
    })
    expect(reader).toHaveBeenCalledTimes(1)
  })
})

describe('traceSummary with blank screens', () => {
  const many: BlankScreens = {
    checked: 40,
    blank: 20,
    runs: Array.from({ length: MAX_BLANK_RUNS }, (_, i) =>
      black(`call@${i * 4 + 1}`, `call@${i * 4 + 2}`, 2)
    ),
    omittedRuns: 5
  }

  it('carries the blank screens when any action was blank, and leaves them out otherwise', async () => {
    const trace = await openTaps([2400, 2401])
    expect(traceSummary(trace, { blankScreens: many }).blankScreens).toEqual(
      many
    )
    const none = { checked: 2, blank: 0, runs: [] }
    expect(traceSummary(trace, { blankScreens: none })).not.toHaveProperty(
      'blankScreens'
    )
  })

  it('lists only the first run when the budget is tight, counting the others', async () => {
    const trace = await openTaps([2400, 2401])
    const long = (i: number) => `call@${i}-${'x'.repeat(90)}`
    const wide: BlankScreens = {
      ...many,
      runs: many.runs.map((run, i) => ({ ...run, from: long(i), to: long(i) }))
    }
    expect(
      JSON.stringify(traceSummary(trace, { blankScreens: wide })).length
    ).toBeGreaterThan(1000)
    const tight = traceSummary(trace, { blankScreens: wide, maxChars: 1000 })
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(1000)
    expect(tight.blankScreens).toEqual({
      ...wide,
      runs: wide.runs.slice(0, 1),
      omittedRuns: 9
    })
  })
})

describe('traceSummary with a blank run longer than its budget', () => {
  it('drops the run, counting it, when its callIds alone outgrow the budget', async () => {
    const trace = await openTaps([2400, 2401])
    const huge: BlankScreens = {
      checked: 2,
      blank: 2,
      runs: [black(`call@${'x'.repeat(600)}`, `call@${'y'.repeat(600)}`, 2)]
    }
    const tight = traceSummary(trace, { blankScreens: huge, maxChars: 1000 })
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(1000)
    expect(tight.blankScreens).toEqual({
      checked: 2,
      blank: 2,
      runs: [],
      omittedRuns: 1
    })
  })
})

describe('imageEntryFor', () => {
  it('picks the frame the player would, the earliest listed among frames of one time', () => {
    const times = [20, 10, 30, 20, 5, 10, 20]
    const frames = times.map((timestamp, i) => ({
      timestamp,
      entry: `resources/f${i}.png`
    }))
    // Only the fields the lookup reads; a whole player payload would add nothing to what this checks.
    const data = { frames, snapshotSources: {} } as unknown as TracePlayerData
    const index = unclaimedFrames(data)
    for (const at of [0, 5, 7, 10, 15, 20, 25, 30, 40]) {
      const expected = nearestFrame(
        frames.filter((frame) => frame.timestamp <= at),
        at
      )
      expect(imageEntryFor(data, index, 'call@1', at)?.entry, `at ${at}`).toBe(
        expected?.entry
      )
    }
  })
})
