import { describe, it, expect, vi } from 'vitest'
import type {
  OrderEvent,
  OrderReplayResult,
  OrderReplayStep,
  ReplayOrder,
  StrictReplayReport
} from '@wdio/devtools-shared'

import {
  OrderedReplay,
  type HeldRequest,
  type OrderPage
} from '../src/ordered-replay.js'

const DOC = 1_800_000_000_000
const PAGE_DOC = 1_900_000_000_000
const USER = 'http://127.0.0.1:4570/user'
const SETTINGS = 'http://127.0.0.1:4570/settings'

const answer = (
  seq: number,
  url: string,
  footprint: Partial<OrderEvent> = {}
): OrderEvent => ({
  doc: DOC,
  seq,
  t: seq * 10,
  kind: 'answer',
  method: 'GET',
  url,
  call: 0,
  ...footprint
})

/** The racy page's passing recording, with what the page looked like before each event and command. */
const RECORDED: ReplayOrder = {
  events: [
    answer(1, USER, {
      dom: 'empty',
      effects: [`request GET ${USER}`, `request GET ${SETTINGS}`]
    }),
    answer(2, SETTINGS, { dom: 'empty' })
  ],
  commands: [
    { command: 'getText', pageSeq: { doc: DOC, seq: 2, dom: 'greeted' } }
  ]
}

/** A page whose steps report the footprint `replayed` gives each event (by URL), and `now` for a state step. */
function fakePage(
  replayed: Record<string, Partial<OrderReplayResult>>,
  now = 'greeted'
) {
  const page = {
    step: vi.fn(
      async ({ step, event }: OrderReplayStep): Promise<OrderReplayResult> => {
        if (step === 'state') {
          return { seen: true, settled: true, doc: PAGE_DOC, dom: now }
        }
        const footprint =
          step === 'settle' ? (replayed[event?.url ?? ''] ?? {}) : {}
        return { seen: true, settled: true, doc: PAGE_DOC, ...footprint }
      }
    ),
    addPreloadScript: vi.fn(async () => 'preload-1'),
    removePreloadScript: vi.fn(async () => undefined)
  } satisfies OrderPage
  return page
}

const held = (url: string): HeldRequest => ({
  method: 'GET',
  url,
  answer: vi.fn(async () => {}),
  fail: vi.fn(async () => {})
})

async function replayWith(
  page: OrderPage,
  options: { strict?: boolean; order?: ReplayOrder } = {}
) {
  const reports: StrictReplayReport[] = []
  const log = vi.fn()
  const replay = new OrderedReplay(options.order ?? RECORDED, log, {
    strict: options.strict ?? true,
    report: (report) => reports.push(report)
  })
  await replay.armPage(page)
  replay.hold(held(USER))
  replay.hold(held(SETTINGS))
  await replay.beforeCommand('getText')
  const divergences = reports.flatMap((r) =>
    r.divergence ? [r.divergence] : []
  )
  return { replay, reports, divergences, log }
}

const FAITHFUL = {
  [USER]: {
    dom: 'empty',
    effects: [`request GET ${USER}`, `request GET ${SETTINGS}`]
  },
  [SETTINGS]: { dom: 'empty' }
}

describe('OrderedReplay in strict mode', () => {
  it('reports once that its checks ran, and no divergence, when every step matches the recording', async () => {
    const { replay, reports, log } = await replayWith(fakePage(FAITHFUL))
    expect(reports).toEqual([{}])
    expect(replay.divergence).toBeUndefined()
    await replay.stop()
    expect(log).toHaveBeenCalledWith(
      'info',
      expect.stringContaining('followed the recording at every check')
    )
  })

  it('reports the page after an event looking different from the recording, naming the event', async () => {
    const { divergences: reports } = await replayWith(
      fakePage({ ...FAITHFUL, [SETTINGS]: { dom: 'user shown' } })
    )
    expect(reports).toEqual([
      {
        check: 'dom',
        message: `The page after answer GET ${USER} differs from the recording (found before answer GET ${SETTINGS})`
      }
    ])
  })

  it('reports the first thing the page did differently between events', async () => {
    const { divergences: reports } = await replayWith(
      fakePage({
        ...FAITHFUL,
        [USER]: { dom: 'empty', effects: [`request GET ${USER}`] }
      })
    )
    expect(reports).toEqual([
      {
        check: 'effects',
        message: `As it loaded, the recording's page did "request GET ${SETTINGS}" where the replay's page did nothing more (before answer GET ${USER})`
      }
    ])
  })

  it('reports the page before a command looking different, once, and stops checking', async () => {
    const { replay, divergences: reports } = await replayWith(
      fakePage(FAITHFUL, 'Hello undefined')
    )
    expect(reports).toEqual([
      {
        check: 'dom',
        message: `The page before getText differs from the recording (after answer GET ${SETTINGS})`
      }
    ])
    expect(replay.divergence).toEqual(reports[0])
  })

  it('checks a timer fired ahead of a click as it checks any other release', async () => {
    // /settings answered at the click's place; the page then fired a timer it already held, then took the click.
    const order: ReplayOrder = {
      events: [
        answer(1, SETTINGS, { dom: 'empty' }),
        {
          doc: DOC,
          seq: 2,
          t: 20,
          kind: 'timer',
          made: 0,
          dom: 'greeted',
          effects: ['timer 100 ms']
        },
        { doc: DOC, seq: 3, t: 30, kind: 'input', input: 'click' }
      ],
      commands: [
        { command: 'click', pageSeq: { doc: DOC, seq: 1 } },
        { command: 'getText', pageSeq: { doc: DOC, seq: 3 } }
      ]
    }
    const page = fakePage({ [SETTINGS]: { dom: 'empty' } })
    const settle = page.step.getMockImplementation()!
    page.step.mockImplementation(async (s: OrderReplayStep) =>
      s.step === 'fire'
        ? {
            seen: true,
            settled: true,
            doc: PAGE_DOC,
            dom: 'greeted',
            effects: []
          }
        : settle(s)
    )
    const reports: StrictReplayReport[] = []
    const replay = new OrderedReplay(order, vi.fn(), {
      strict: true,
      report: (report) => reports.push(report)
    })
    await replay.armPage(page)
    replay.hold(held(SETTINGS))
    await replay.beforeCommand('click')

    expect(page.step).toHaveBeenCalledWith(
      expect.objectContaining({ step: 'fire' })
    )
    expect(
      reports.flatMap((r) => (r.divergence ? [r.divergence] : []))
    ).toEqual([expect.objectContaining({ check: 'effects' })])
  })

  it('compares nothing the page kept no record of, rather than an empty list', async () => {
    const { divergences } = await replayWith(
      fakePage({ ...FAITHFUL, [USER]: { dom: 'empty' } })
    )
    expect(divergences).toEqual([])
  })

  it('reports a recorded event the replay never saw', async () => {
    const page = fakePage(FAITHFUL)
    page.step.mockImplementation(
      async ({ step, event }: OrderReplayStep): Promise<OrderReplayResult> =>
        step === 'settle' && event?.url === SETTINGS
          ? { seen: false, settled: false, doc: PAGE_DOC }
          : { seen: true, settled: true, doc: PAGE_DOC, ...FAITHFUL[USER] }
    )
    const { divergences: reports } = await replayWith(page)
    expect(reports).toEqual([
      {
        check: 'event',
        message: `The recording's answer GET ${SETTINGS} did not happen in the replay: the page did not see it`
      }
    ])
  })

  it('checks nothing in loose mode', async () => {
    const page = fakePage({ [USER]: { dom: 'other' } }, 'other')
    const { divergences: reports } = await replayWith(page, { strict: false })
    expect(reports).toEqual([])
    expect(page.step).not.toHaveBeenCalledWith(
      expect.objectContaining({ step: 'state' })
    )
  })

  it('replays a recording without footprints loosely, and says so', async () => {
    const bare: ReplayOrder = {
      events: [answer(1, USER), answer(2, SETTINGS)],
      commands: [{ command: 'getText', pageSeq: { doc: DOC, seq: 2 } }]
    }
    const { reports, log } = await replayWith(
      fakePage({ [USER]: { dom: 'x' } }),
      { order: bare }
    )
    expect(reports).toEqual([])
    expect(log).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('replays without strict checks')
    )
  })

  it('compares the first page before a command that comes before any released event', async () => {
    const early: ReplayOrder = {
      events: [answer(1, USER, { dom: 'empty' })],
      commands: [
        { command: 'getTitle', pageSeq: { doc: DOC, seq: 0, dom: 'blank' } }
      ]
    }
    const page = fakePage({}, 'changed')
    const reports: StrictReplayReport[] = []
    const replay = new OrderedReplay(early, vi.fn(), {
      strict: true,
      report: (report) => reports.push(report)
    })
    await replay.armPage(page)
    await replay.beforeCommand('getTitle')
    expect(reports).toEqual([
      {
        divergence: {
          check: 'dom',
          message:
            'The page before getTitle differs from the recording (as it loaded)'
        }
      }
    ])
  })
})
