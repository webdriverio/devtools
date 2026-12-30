import { describe, expect, it } from 'vitest'
import { noteWorker, type CommandLog } from '@wdio/devtools-shared'

import {
  recordedBeside,
  rerunScope,
  rowsBeside
} from '../src/controller/rerun-rows.js'
import type { SuiteStatsFragment } from '../src/controller/types.js'

const at = (time: number) => new Date(time)
const RUN = [
  {
    login: {
      uid: 'login',
      title: 'login',
      state: 'passed',
      start: at(0),
      end: at(100),
      tests: [
        { uid: 'a', title: 'a', state: 'passed', start: at(0), end: at(100) }
      ]
    },
    cart: {
      uid: 'cart',
      title: 'cart',
      state: 'running',
      start: at(200),
      tests: [{ uid: 'b', title: 'b', state: 'running', start: at(200) }]
    }
  }
] as unknown as Record<string, SuiteStatsFragment>[]
const row = (timestamp: number, testUid?: string) =>
  ({ command: 'click', args: [], timestamp, testUid }) as CommandLog

describe('a rerun beside running tests', () => {
  it('is about its entry, and knows what runs beside it', () => {
    const scope = rerunScope(RUN, ['login'])
    expect([...scope.own]).toEqual(['login', 'a'])
    expect(scope).toMatchObject({ running: false, othersRunning: true })
  })

  it('knows the run goes on when its next test is only listed, or not yet', () => {
    const next = structuredClone(RUN)
    Object.assign(next[0].cart, { state: 'failed', end: at(300) })
    next[0].cart.tests![0].state = 'pending'
    expect(rerunScope(next, ['a']).othersRunning).toBe(true)
    expect(rerunScope(next, ['b']).running).toBe(true)

    const between = structuredClone(RUN)
    between[0].cart.tests![0].state = 'passed'
    expect(rerunScope(between, ['a']).othersRunning).toBe(true)
    Object.assign(between[0].cart, { state: 'passed', end: at(300) })
    expect(rerunScope(between, ['a']).othersRunning).toBe(false)
  })

  it('clears its rows by tag, and by their place where the tag names no row', () => {
    const { own } = rerunScope(RUN, ['a'])
    const rows = [row(10, 'a'), row(20, 'cucumber:a'), row(210, 'b'), row(220)]
    expect(rowsBeside(rows, own, RUN)).toEqual(rows.slice(2))
  })

  it("clears the pages it loaded, so they do not move to its worker's next test", () => {
    const get = (startTime: number, timestamp: number, testUid: string) =>
      ({ ...row(timestamp, testUid), startTime }) as CommandLog
    const [mine, next, other] = [
      get(10, 30, 'a'),
      get(210, 230, 'b'),
      get(12, 40, 'c')
    ]
    const page = (timestamp: number) => ({ timestamp })
    const [own, late, following, beside] = [20, 90, 220, 25].map(page)
    noteWorker([mine, next, own, late, following], 1)
    noteWorker([other, beside], 2)
    expect(
      recordedBeside(
        [own, beside, late, following],
        [mine, next, other],
        [next, other]
      )
    ).toEqual([beside, following])
  })
})
