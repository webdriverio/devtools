import { afterEach, describe, it, expect, vi } from 'vitest'

import {
  afterOrderedCommand,
  beforeOrderedCommand,
  drainReplayedTest,
  endReplayedTest,
  placeCommand,
  sendReplayReport
} from '../src/ordered-replay-commands.js'
import { configureOrderRecording } from '../src/order-recording.js'
import {
  isReplaying,
  orderedReplay,
  takeReplayReport
} from '../src/network-replay.js'
import type { OrderedReplay } from '../src/ordered-replay.js'

vi.mock('../src/network-replay.js', () => ({
  isReplaying: vi.fn(async () => false),
  orderedReplay: vi.fn(),
  takeReplayReport: vi.fn(async () => undefined)
}))

function replay() {
  const calls: string[] = []
  const ordered = {
    passThrough: vi.fn((on: boolean) => calls.push(`passThrough ${on}`)),
    beforeCommand: vi.fn(
      async (command: string, onPlaced?: () => Promise<void>) => {
        calls.push(`before ${command}`)
        await onPlaced?.()
      }
    ),
    whileWaiting: vi.fn(async () => {
      calls.push('while waiting')
    }),
    releaseHeld: vi.fn(() => calls.push('release held')),
    recordedWhereItReturned: vi.fn(() => false)
  }
  vi.mocked(orderedReplay).mockReturnValue(
    ordered as unknown as OrderedReplay // only the calls these helpers make
  )
  return { ordered, calls }
}

afterEach(() => {
  vi.mocked(orderedReplay).mockReturnValue(undefined)
  vi.mocked(takeReplayReport).mockClear()
})

describe('beforeOrderedCommand', () => {
  it('resolves at once outside an ordered replay', async () => {
    await expect(beforeOrderedCommand('click')).resolves.toBeUndefined()
    expect(() => afterOrderedCommand('execute')).not.toThrow()
    await expect(endReplayedTest(undefined)).resolves.toBeUndefined()
  })

  it('gives a command that only may wait what the page saw while it ran only when its recording noted where it returned', async () => {
    const { ordered, calls } = replay()
    await beforeOrderedCommand('getText', 'when-recorded')
    ordered.recordedWhereItReturned.mockReturnValue(true)
    await beforeOrderedCommand('getText', 'when-recorded')
    expect(calls).toEqual([
      'passThrough false',
      'before getText',
      'passThrough false',
      'before getText',
      'while waiting'
    ])
  })

  it("releases the command's recorded window, and for a wait what the page saw while it ran", async () => {
    const { calls } = replay()
    await beforeOrderedCommand('click')
    await beforeOrderedCommand('waitUntil', true)
    expect(calls).toEqual([
      'passThrough false',
      'before click',
      'passThrough false',
      'before waitUntil',
      'while waiting'
    ])
  })

  it("answers a test script's own requests at once until the script ends", async () => {
    const { calls } = replay()
    await beforeOrderedCommand('executeScript')
    afterOrderedCommand('executeScript')
    afterOrderedCommand('click')
    expect(calls).toEqual([
      'passThrough false',
      'before executeScript',
      'passThrough true',
      'passThrough false'
    ])
  })

  it('answers what is still held at the end of a test, then sends its report', async () => {
    const { calls } = replay()
    const report = { served: 1, unserved: [] }
    vi.mocked(takeReplayReport).mockResolvedValueOnce(report)
    const capturer = {
      sendUpstream: vi.fn(() => calls.push('report sent'))
    }
    await endReplayedTest(capturer)
    expect(calls).toEqual(['passThrough false', 'release held', 'report sent'])
    expect(capturer.sendUpstream).toHaveBeenCalledWith('replayReport', report)
  })

  it('drains the page after answering what is held, so what it refused since counts for this test', async () => {
    const { calls } = replay()
    vi.mocked(isReplaying).mockResolvedValueOnce(true)
    vi.mocked(takeReplayReport).mockImplementationOnce(async () => {
      calls.push('report taken')
      return { served: 1, unserved: [], blocked: ['GET http://x/late'] }
    })
    const drain = vi.fn(async () => calls.push('drain'))
    await endReplayedTest({ sendUpstream: vi.fn() }, drain)
    expect(calls).toEqual([
      'passThrough false',
      'release held',
      'drain',
      'report taken'
    ])
  })

  it('sends nothing and drains nothing outside a replayed rerun', async () => {
    const capturer = { sendUpstream: vi.fn() }
    const drain = vi.fn(async () => undefined)
    await endReplayedTest(capturer, drain)
    expect(capturer.sendUpstream).not.toHaveBeenCalled()
    expect(drain).not.toHaveBeenCalled()
  })
})

describe('drainReplayedTest and sendReplayReport', () => {
  it('drains a replayed page without taking the report', async () => {
    vi.mocked(isReplaying).mockResolvedValueOnce(true)
    const drain = vi.fn(async () => undefined)
    await drainReplayedTest(drain)
    expect(drain).toHaveBeenCalledOnce()
    expect(takeReplayReport).not.toHaveBeenCalled()
  })

  it('takes the report even without a capturer to send it to', async () => {
    vi.mocked(takeReplayReport).mockResolvedValueOnce({
      served: 1,
      unserved: []
    })
    await expect(sendReplayReport(undefined)).resolves.toBeUndefined()
    expect(takeReplayReport).toHaveBeenCalledOnce()
  })

  it('sends a taken report through the capturer as replayReport', async () => {
    const report = { served: 2, unserved: [] }
    vi.mocked(takeReplayReport).mockResolvedValueOnce(report)
    const capturer = { sendUpstream: vi.fn() }
    await sendReplayReport(capturer)
    expect(capturer.sendUpstream).toHaveBeenCalledOnce()
    expect(capturer.sendUpstream).toHaveBeenCalledWith('replayReport', report)
  })

  it('sends nothing when there is no report to take', async () => {
    const capturer = { sendUpstream: vi.fn() }
    await sendReplayReport(capturer)
    expect(takeReplayReport).toHaveBeenCalledOnce()
    expect(capturer.sendUpstream).not.toHaveBeenCalled()
  })
})

describe('placeCommand', () => {
  it("takes a wait's place, and its start, before what the page saw while it waited is released", async () => {
    const { ordered, calls } = replay()
    configureOrderRecording(true)
    let placedBeforeWaiting = 0
    ordered.whileWaiting.mockImplementation(async () => {
      placedBeforeWaiting = Date.now()
      await new Promise((resolve) => setTimeout(resolve, 20))
      calls.push('while waiting')
    })
    const place = await placeCommand('waitUntil', true, async () => {
      calls.push('mark')
      return { doc: 1, seq: 2 }
    })
    configureOrderRecording(false)
    expect(calls).toEqual([
      'passThrough false',
      'before waitUntil',
      'mark',
      'while waiting'
    ])
    expect(place.pageSeq).toEqual({ doc: 1, seq: 2 })
    expect(place.placedAt).toBeLessThanOrEqual(placedBeforeWaiting)
  })

  it('reads no mark when the run records no order, and still says when the command was placed', async () => {
    const readMark = vi.fn()
    const before = Date.now()
    const place = await placeCommand('click', false, readMark)
    expect(readMark).not.toHaveBeenCalled()
    expect(place.pageSeq).toBeUndefined()
    expect(place.placedAt).toBeGreaterThanOrEqual(before)
  })
})
