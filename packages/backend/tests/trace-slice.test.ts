/**
 * Splitting an accumulated run into per-test slices.
 *
 * Commands are attributed by `testUid`; every other stream is bounded by the
 * test's own window. The cases that matter are the ones where those two
 * disagree, and the ones where a window is unusable.
 */

import { describe, it, expect } from 'vitest'
import { noteWorker } from '@wdio/devtools-shared'
import { sliceRun, sliceRunByTest } from '../src/trace-slice.js'
import { freshRun } from '../src/baseline/utils.js'
import type { ActiveRun, TimeWindowNode } from '../src/baseline/types.js'

function node(o: Partial<TimeWindowNode> = {}): TimeWindowNode {
  return { uid: 't1', kind: 'test', childUids: [], start: 100, end: 200, ...o }
}

function run(o: Partial<ActiveRun> = {}): ActiveRun {
  return { ...freshRun(), ...o }
}

const twoTests = new Map([
  ['t1', node({ uid: 't1', title: 'first', start: 100, end: 200 })],
  ['t2', node({ uid: 't2', title: 'second', start: 200, end: 300 })]
])

describe('sliceRunByTest', () => {
  it('gives each test its own commands, by uid rather than by clock', () => {
    // The uid is what the adapter stamped; trusting it beats re-deriving
    // attribution from timestamps that can tie at a boundary.
    const sliced = sliceRunByTest(
      run({
        nodes: twoTests,
        commands: [
          { command: 'a', args: [], timestamp: 150, testUid: 't1' },
          { command: 'b', args: [], timestamp: 250, testUid: 't2' },
          { command: 'c', args: [], timestamp: 150, testUid: 't2' }
        ]
      })
    )

    expect(sliced.map((s) => s.uid)).toEqual(['t1', 't2'])
    expect(sliced[0]!.run.commands.map((c) => c.command)).toEqual(['a'])
    // `c` is timestamped inside t1's window but belongs to t2.
    expect(sliced[1]!.run.commands.map((c) => c.command)).toEqual(['b', 'c'])
  })

  it('drops a command no test claimed', () => {
    const sliced = sliceRunByTest(
      run({
        nodes: twoTests,
        commands: [{ command: 'orphan', args: [], timestamp: 150 }]
      })
    )

    expect(sliced.every((s) => s.run.commands.length === 0)).toBe(true)
  })

  it('bounds the timestamped streams by the test window, inclusively', () => {
    const sliced = sliceRunByTest(
      run({
        nodes: twoTests,
        consoleLogs: [
          { type: 'log', args: [], timestamp: 100, source: 'browser' },
          { type: 'log', args: [], timestamp: 201, source: 'browser' }
        ],
        mutations: [{ timestamp: 200 } as never, { timestamp: 99 } as never]
      })
    )

    // A row stamped exactly on a boundary belongs to that test.
    expect(sliced[0]!.run.consoleLogs.map((c) => c.timestamp)).toEqual([100])
    expect(sliced[0]!.run.mutations).toHaveLength(1)
  })

  it('bounds the recorded order events by the test window on their page clock', () => {
    // doc + t is the event's epoch time; 40 + 60 = 100 sits on t1's start.
    const sliced = sliceRunByTest(
      run({
        nodes: twoTests,
        orderEvents: [
          { doc: 40, seq: 1, t: 60, kind: 'timer' },
          { doc: 40, seq: 2, t: 200, kind: 'input' },
          { doc: 40, seq: 3, t: 261, kind: 'frame' }
        ]
      })
    )

    expect(sliced[0]!.run.orderEvents.map((e) => e.seq)).toEqual([1])
    expect(sliced[1]!.run.orderEvents.map((e) => e.seq)).toEqual([2])
  })

  it('places a request in the test it started in, by epoch time rather than its performance.now() start', () => {
    const request = (id: string, timestamp: number, wallTime?: number) => ({
      id,
      url: `/${id}`,
      method: 'GET',
      type: 'fetch' as const,
      timestamp,
      wallTime,
      startTime: 5,
      endTime: 500
    })
    const sliced = sliceRunByTest(
      run({
        nodes: twoTests,
        networkRequests: [
          request('page', 150),
          request('bidi', 260, 250),
          request('outside', 400)
        ]
      })
    )

    expect(sliced.map((s) => s.run.networkRequests.map((r) => r.id))).toEqual([
      ['page'],
      ['bidi']
    ])
  })

  it('skips a test with no usable window rather than giving it the whole run', () => {
    const sliced = sliceRunByTest(
      run({
        nodes: new Map([
          ['t1', node({ uid: 't1', start: undefined })],
          ['t2', node({ uid: 't2', end: undefined })],
          ['t3', node({ uid: 't3', start: 300, end: 200 })]
        ]),
        commands: [{ command: 'a', args: [], timestamp: 1, testUid: 't1' }]
      })
    )

    expect(sliced).toEqual([])
  })

  it("leaves out what a parallel worker's test did at the same time", () => {
    const mine = { command: 'a', args: [], timestamp: 150, testUid: 't1' }
    const line = (text: string) => ({
      type: 'log' as const,
      args: [text],
      timestamp: 150
    })
    const consoleLogs = [line('mine'), line('theirs')]
    noteWorker([mine, consoleLogs[0]], 1)
    noteWorker([consoleLogs[1]], 2)
    const [first] = sliceRunByTest(
      run({ nodes: twoTests, commands: [mine], consoleLogs })
    )
    expect(first!.run.consoleLogs).toEqual([consoleLogs[0]])
  })

  // Regression: with no command to go by, every worker's rows counted as the test's own.
  it("leaves out a parallel test's rows when the test ran no command", () => {
    const skipped = node()
    const theirs = { type: 'log' as const, args: ['theirs'], timestamp: 150 }
    noteWorker([skipped], 1)
    noteWorker([theirs], 2)
    const [first] = sliceRunByTest(
      run({ nodes: new Map([['t1', skipped]]), consoleLogs: [theirs] })
    )
    expect(first!.run.consoleLogs).toEqual([])
  })

  // Regression: the commands named the first test's worker only, and hid the evidence of the one that ran none.
  it('keeps the rows of every worker whose test the slice holds', () => {
    const [quiet, busy] = [node({ uid: 't2' }), node()]
    const command = { command: 'a', args: [], timestamp: 150, testUid: 't1' }
    const lines = ['busy', 'quiet', 'other'].map((text) => ({
      type: 'log' as const,
      args: [text],
      timestamp: 150
    }))
    noteWorker([busy, command, lines[0]], 1)
    noteWorker([quiet, lines[1]], 2)
    noteWorker([lines[2]], 3)
    const sliced = sliceRun(
      run({ consoleLogs: lines }),
      [command],
      { start: 100, end: 200 },
      new Map(),
      [busy, quiet]
    )
    expect(sliced.consoleLogs).toEqual([lines[0], lines[1]])
  })

  it('ignores suites', () => {
    const sliced = sliceRunByTest(
      run({
        nodes: new Map([
          ['s1', node({ uid: 's1', kind: 'suite' })],
          ['t1', node({ uid: 't1' })]
        ])
      })
    )

    expect(sliced.map((s) => s.uid)).toEqual(['t1'])
  })

  it('carries one node so the slice opens one group, not the run’s', () => {
    const sliced = sliceRunByTest(run({ nodes: twoTests }))

    expect([...sliced[0]!.run.nodes.keys()]).toEqual(['t1'])
  })

  it('shares sources rather than slicing them', () => {
    // The Source tab needs the file a command points at; a run's sources are
    // small next to its frames.
    const sources = { '/a.py': 'print(1)' }
    const sliced = sliceRunByTest(run({ nodes: twoTests, sources }))

    expect(sliced[0]!.run.sources).toEqual(sources)
  })
})
