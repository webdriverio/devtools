import { describe, it, expect, vi } from 'vitest'
import type {
  OrderEvent,
  OrderReplayStep,
  ReplayOrder
} from '@wdio/devtools-shared'

import {
  OrderedReplay,
  type HeldRequest,
  type OrderPage
} from '../src/ordered-replay.js'

const DOC = 1_800_000_000_000
const USER = 'http://127.0.0.1:4570/user'
const SETTINGS = 'http://127.0.0.1:4570/settings'

const answer = (seq: number, url: string): OrderEvent => ({
  doc: DOC,
  seq,
  t: seq * 10,
  kind: 'answer',
  method: 'GET',
  url,
  call: 0
})
const timer = (seq: number, made: number): OrderEvent => ({
  doc: DOC,
  seq,
  t: seq * 10,
  kind: 'timer',
  made
})
const click = (seq: number): OrderEvent => ({
  doc: DOC,
  seq,
  t: seq * 10,
  kind: 'input',
  input: 'click'
})

/** The racy page's recording where /settings answered first and the button was clicked before /user answered. */
const RACE: ReplayOrder = {
  events: [timer(1, 0), answer(2, SETTINGS), click(3), answer(4, USER)],
  commands: [
    { command: 'waitForEnabled', pageSeq: { doc: DOC, seq: 0 } },
    { command: 'click', pageSeq: { doc: DOC, seq: 2 } },
    { command: 'getText', pageSeq: { doc: DOC, seq: 4 } }
  ]
}

/** The replay's own document, which reports its `timeOrigin` rather than the recording's. */
const PAGE_DOC = 1_900_000_000_000

function fakePage(pageDoc = () => PAGE_DOC) {
  const steps: string[] = []
  const page = {
    step: vi.fn(async ({ step, event, nth, doc }: OrderReplayStep) => {
      const own = pageDoc()
      if (doc !== undefined && doc !== own) {
        return { seen: false, settled: false, doc: own }
      }
      // The document probe a replay makes before a document's first event is not one of its steps.
      if (doc !== undefined) {
        steps.push(
          `${step} ${event?.kind}${event?.url ? ` ${new URL(event.url).pathname}` : ''}${nth === undefined ? '' : ` #${nth}`}`
        )
      }
      return { seen: true, settled: true, doc: own }
    }),
    addPreloadScript: vi.fn(async () => 'preload-1'),
    removePreloadScript: vi.fn(async () => undefined)
  } satisfies OrderPage
  return { page, steps }
}

function held(url: string, log: string[]): HeldRequest {
  return {
    method: 'GET',
    url,
    answer: vi.fn(async () => {
      log.push(`answer ${new URL(url).pathname}`)
    }),
    fail: vi.fn(async () => {
      log.push(`fail ${new URL(url).pathname}`)
    })
  }
}

const log = vi.fn()

describe('OrderedReplay', () => {
  it('claims only the requests the recording answered in its order', () => {
    const replay = new OrderedReplay(RACE, log)
    expect(replay.claims('get', USER)).toBe(true)
    expect(replay.claims('GET', `${SETTINGS}#top`)).toBe(true)
    expect(replay.claims('POST', USER)).toBe(false)
    expect(replay.claims('GET', 'http://127.0.0.1:4570/app.js')).toBe(false)
  })

  it('switches the page to replay mode with a preload of its own, removed at the end', async () => {
    const replay = new OrderedReplay(RACE, log)
    const { page } = fakePage()
    expect(await replay.armPage(page)).toBe(true)
    expect(page.addPreloadScript).toHaveBeenCalledWith(
      expect.stringContaining('__wdioReplayOrder')
    )
    await replay.stop()
    expect(page.removePreloadScript).toHaveBeenCalledWith('preload-1')
  })

  it('keeps replaying in an armed session when a later one refuses the preload', async () => {
    const replay = new OrderedReplay(RACE, log)
    const { page, steps } = fakePage()
    const refusing = fakePage()
    refusing.page.addPreloadScript.mockRejectedValueOnce(new Error('no BiDi'))
    expect(await replay.armPage(page)).toBe(true)
    expect(await replay.armPage(refusing.page)).toBe(false)
    replay.hold(held(SETTINGS, []))
    await replay.beforeCommand('waitForEnabled')
    await replay.whileWaiting()
    expect(steps).toContain('settle answer /settings')
    expect(refusing.page.step).not.toHaveBeenCalled()
  })

  it('places a negated matcher by its recorded expect.not row', async () => {
    const replay = new OrderedReplay(
      {
        events: [timer(1, 0), answer(2, SETTINGS), click(3), answer(4, USER)],
        commands: [
          {
            command: 'expect.not.toBeDisplayed',
            pageSeq: { doc: DOC, seq: 1 }
          },
          { command: 'click', pageSeq: { doc: DOC, seq: 3 } }
        ]
      },
      log
    )
    const { page } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(SETTINGS, sent))

    // The assertion hook starts with only the matcher name; `.not` is recorded on the row.
    await replay.beforeCommand('expect.toBeDisplayed')
    await replay.whileWaiting()
    expect(sent).toEqual(['answer /settings'])

    await replay.beforeCommand('click')
    await replay.whileWaiting()
    expect(sent).toEqual(['answer /settings'])
  })

  it('releases each event before the command it preceded, in recorded order, and holds what came after', async () => {
    const replay = new OrderedReplay(RACE, log)
    const { page, steps } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(USER, sent))
    replay.hold(held(SETTINGS, sent))

    await replay.beforeCommand('waitForEnabled')
    expect(steps).toEqual([])
    // The wait polls: what the page saw while it ran is released, up to the click only the next command causes.
    await replay.whileWaiting()
    expect(steps).toEqual([
      'fire timer',
      'expect answer /settings',
      'settle answer /settings'
    ])
    expect(sent).toEqual(['answer /settings'])

    await replay.beforeCommand('click')
    await replay.whileWaiting()
    expect(sent).toEqual(['answer /settings'])

    await replay.beforeCommand('getText')
    expect(steps.slice(3)).toEqual([
      'settle input #0',
      'expect answer /user',
      'settle answer /user'
    ])
    expect(sent).toEqual(['answer /settings', 'answer /user'])
  })

  it('releases what the page saw between an input command place and its input before the command runs', async () => {
    // /user and /settings answered after the click's place was read but before the click reached the page.
    const replay = new OrderedReplay(
      {
        events: [timer(1, 0), answer(2, USER), answer(3, SETTINGS), click(4)],
        commands: [
          { command: 'click', pageSeq: { doc: DOC, seq: 1 } },
          { command: 'getText', pageSeq: { doc: DOC, seq: 4 } }
        ]
      },
      log
    )
    const { page, steps } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(USER, sent))
    replay.hold(held(SETTINGS, sent))

    await replay.beforeCommand('click')
    expect(steps).toEqual([
      'fire timer',
      'expect answer /user',
      'settle answer /user',
      'expect answer /settings',
      'settle answer /settings'
    ])
    expect(sent).toEqual(['answer /user', 'answer /settings'])

    await replay.beforeCommand('getText')
    expect(steps.slice(5)).toEqual(['settle input #0'])
  })

  it('fires before an input command a timer the page already holds, then the answers held after it', async () => {
    const replay = new OrderedReplay(
      {
        events: [answer(1, SETTINGS), timer(2, 0), answer(3, USER), click(4)],
        commands: [
          { command: 'click', pageSeq: { doc: DOC, seq: 1 } },
          { command: 'getText', pageSeq: { doc: DOC, seq: 4 } }
        ]
      },
      log
    )
    const { page, steps } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(USER, sent))
    replay.hold(held(SETTINGS, sent))

    await replay.beforeCommand('click')
    expect(steps).toEqual([
      'expect answer /settings',
      'settle answer /settings',
      'fire timer',
      'expect answer /user',
      'settle answer /user'
    ])
    expect(sent).toEqual(['answer /settings', 'answer /user'])
  })

  it('stops before an input command at a timer the page does not hold yet, without skipping it', async () => {
    // A timer after the click's place may be one the click itself sets (a pointerdown handler): it and what follows wait.
    const replay = new OrderedReplay(
      {
        events: [answer(1, SETTINGS), timer(2, 0), answer(3, USER), click(4)],
        commands: [
          { command: 'click', pageSeq: { doc: DOC, seq: 1 } },
          { command: 'getText', pageSeq: { doc: DOC, seq: 4 } }
        ]
      },
      log
    )
    let timerSet = false
    const { page } = fakePage()
    const step = page.step.getMockImplementation()!
    page.step.mockImplementation(async (s: OrderReplayStep) =>
      s.step === 'fire' && !timerSet
        ? { seen: false, settled: false, doc: PAGE_DOC }
        : step(s)
    )
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(USER, sent))
    replay.hold(held(SETTINGS, sent))

    await replay.beforeCommand('click')
    expect(sent).toEqual(['answer /settings'])
    // The click set the timer: the next release fires it, then answers /user, nothing skipped.
    timerSet = true
    await replay.beforeCommand('getText')
    expect(sent).toEqual(['answer /settings', 'answer /user'])
    expect(log).not.toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('skipped')
    )
  })

  it('does not answer early a request the page has not made yet', async () => {
    const replay = new OrderedReplay(
      {
        events: [answer(1, USER), click(2)],
        commands: [
          { command: 'click', pageSeq: { doc: DOC, seq: 0 } },
          { command: 'getText', pageSeq: { doc: DOC, seq: 2 } }
        ]
      },
      log
    )
    const { page, steps } = fakePage()
    await replay.armPage(page)

    await replay.beforeCommand('click')
    expect(steps).toEqual([])
  })

  it('leaves what came after a reading command place for the command after it', async () => {
    const replay = new OrderedReplay(
      {
        events: [answer(1, USER), click(2)],
        commands: [
          { command: 'getText', pageSeq: { doc: DOC, seq: 0 } },
          { command: 'click', pageSeq: { doc: DOC, seq: 1 } }
        ]
      },
      log
    )
    const { page, steps } = fakePage()
    await replay.armPage(page)
    replay.hold(held(USER, []))

    await replay.beforeCommand('getText')
    expect(steps).toEqual([])
  })

  it('releases, before each unplaced action sequence, the input an earlier one caused and what the page saw after it', async () => {
    // Two clicks through actions(), with /user answered between them; no row places either sequence.
    const twoClicks: ReplayOrder = {
      events: [answer(1, SETTINGS), click(2), answer(3, USER), click(4)],
      commands: [
        { command: 'getTitle', pageSeq: { doc: DOC, seq: 0 } },
        { command: 'getText', pageSeq: { doc: DOC, seq: 4 } }
      ]
    }
    const replay = new OrderedReplay(twoClicks, log)
    const { page, steps } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(USER, sent))
    replay.hold(held(SETTINGS, sent))

    await replay.beforeCommand('getTitle')
    await replay.beforeUnplacedInput()
    expect(sent).toEqual(['answer /settings'])
    await replay.beforeUnplacedInput()
    expect(steps.slice(2)).toEqual([
      'settle input #0',
      'expect answer /user',
      'settle answer /user'
    ])
    expect(sent).toEqual(['answer /settings', 'answer /user'])

    // The next placed command releases the second sequence's input only.
    await replay.beforeCommand('getText')
    expect(steps.slice(5)).toEqual(['settle input #1'])
  })

  it('leaves the click for the sequence that sends it, after a sequence that only moved the pointer', async () => {
    // getTitle, a move-only actions(), a click through actions(), getText; /user answered after the click.
    const moveThenClick: ReplayOrder = {
      events: [answer(1, SETTINGS), click(2), answer(3, USER)],
      commands: [
        { command: 'getTitle', pageSeq: { doc: DOC, seq: 0 } },
        { command: 'getText', pageSeq: { doc: DOC, seq: 3 } }
      ]
    }
    let clicked = false
    const { page } = fakePage()
    const step = page.step.getMockImplementation()!
    page.step.mockImplementation(async (s: OrderReplayStep) =>
      s.event?.kind === 'input' && !clicked
        ? { seen: false, settled: false, doc: PAGE_DOC }
        : step(s)
    )
    const replay = new OrderedReplay(moveThenClick, log)
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(USER, sent))
    replay.hold(held(SETTINGS, sent))

    await replay.beforeCommand('getTitle')
    await replay.beforeUnplacedInput()
    // The move caused no input, so the click sequence must not take the recorded click as already seen.
    await replay.beforeUnplacedInput()
    expect(sent).toEqual(['answer /settings'])
    // A short check: a pointer move caused nothing, so the page is not given its full bound to show the click.
    expect(page.step).toHaveBeenCalledWith(
      expect.objectContaining({ step: 'settle', within: 250 })
    )
    clicked = true
    await replay.beforeCommand('getText')
    expect(sent).toEqual(['answer /settings', 'answer /user'])
  })

  it('releases while a command waits only through where the recorded command returned', async () => {
    // A lookup that waited for /settings, then a timer the recording saw only after the lookup had returned.
    const replay = new OrderedReplay(
      {
        events: [answer(1, SETTINGS), timer(2, 0)],
        commands: [
          {
            command: 'findElement',
            pageSeq: { doc: DOC, seq: 0 },
            until: { doc: DOC, seq: 1 }
          },
          { command: 'getText', pageSeq: { doc: DOC, seq: 2 } }
        ]
      },
      log
    )
    const { page, steps } = fakePage()
    await replay.armPage(page)
    replay.hold(held(SETTINGS, []))

    await replay.beforeCommand('findElement')
    expect(replay.recordedWhereItReturned()).toBe(true)
    await replay.whileWaiting()
    expect(steps).toEqual([
      'expect answer /settings',
      'settle answer /settings'
    ])
    await replay.beforeCommand('getText')
    expect(replay.recordedWhereItReturned()).toBe(false)
    expect(steps.slice(2)).toEqual(['fire timer'])
  })

  it("calls back at an input command's place, before what preceded its input, which came in while it ran", async () => {
    const replay = new OrderedReplay(
      {
        events: [timer(1, 0), answer(2, USER), answer(3, SETTINGS), click(4)],
        commands: [
          { command: 'click', pageSeq: { doc: DOC, seq: 2 } },
          { command: 'getText', pageSeq: { doc: DOC, seq: 4 } }
        ]
      },
      log
    )
    const { page, steps } = fakePage()
    await replay.armPage(page)
    replay.hold(held(USER, []))
    replay.hold(held(SETTINGS, []))

    await replay.beforeCommand('click', async () => {
      steps.push('placed')
    })
    expect(steps).toEqual([
      'fire timer',
      'expect answer /user',
      'settle answer /user',
      'placed',
      'expect answer /settings',
      'settle answer /settings'
    ])
  })

  it("gives an action sequence after a waiting command what came between that command's end and its input", async () => {
    // A poll that returned at /settings, /user answered after it, then a click through actions(); no row places it.
    const replay = new OrderedReplay(
      {
        events: [answer(1, SETTINGS), answer(2, USER), click(3)],
        commands: [
          {
            command: 'isEnabled',
            pageSeq: { doc: DOC, seq: 0 },
            until: { doc: DOC, seq: 1 }
          },
          { command: 'getText', pageSeq: { doc: DOC, seq: 3 } }
        ]
      },
      log
    )
    const { page } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(SETTINGS, sent))
    replay.hold(held(USER, sent))

    await replay.beforeCommand('isEnabled')
    await replay.whileWaiting()
    expect(sent).toEqual(['answer /settings'])
    await replay.beforeUnplacedInput()
    expect(sent).toEqual(['answer /settings', 'answer /user'])
  })

  it('answers each call to one URL as the call the recording released, whatever order they were made in', async () => {
    const second: OrderEvent = { ...answer(1, USER), call: 1 }
    const first: OrderEvent = { ...answer(2, USER), seq: 2, call: 0 }
    const replay = new OrderedReplay(
      {
        events: [second, first],
        commands: [{ command: 'getText', pageSeq: { doc: DOC, seq: 2 } }]
      },
      log
    )
    const { page } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    const call = (n: number): HeldRequest => ({
      ...held(USER, sent),
      answer: vi.fn(async () => {
        sent.push(`call ${n}`)
      })
    })
    replay.hold(call(0))
    replay.hold(call(1))
    await replay.beforeCommand('getText')
    expect(sent).toEqual(['call 1', 'call 0'])
  })

  it('intercepts the URLs of failed answers too, and stops holding while a test script runs', () => {
    const failed: OrderEvent = {
      ...answer(1, `${SETTINGS}#x`),
      kind: 'answer-failed'
    }
    const replay = new OrderedReplay(
      { events: [failed, answer(2, USER)], commands: RACE.commands },
      log
    )
    expect(replay.urls()).toEqual([SETTINGS, USER])
  })

  it("answers a test script's request at once, keeping its call's place for the calls after it", async () => {
    const replay = new OrderedReplay(
      {
        events: [answer(1, USER), { ...answer(2, USER), call: 1 }],
        commands: [{ command: 'getText', pageSeq: { doc: DOC, seq: 2 } }]
      },
      log
    )
    const { page } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    const call = (n: number): HeldRequest => ({
      ...held(USER, sent),
      answer: vi.fn(async () => {
        sent.push(`call ${n}`)
      })
    })
    replay.passThrough(true)
    replay.hold(call(0))
    replay.passThrough(false)
    expect(sent).toEqual(['call 0'])
    replay.hold(call(1))
    await replay.beforeCommand('getText')
    expect(sent).toEqual(['call 0', 'call 1'])
  })

  it('warns when the page was still reading a body after an event, and goes on', async () => {
    const notes = vi.fn()
    const replay = new OrderedReplay(
      {
        events: [timer(1, 0)],
        commands: [{ command: 'getText', pageSeq: { doc: DOC, seq: 1 } }]
      },
      notes
    )
    const { page } = fakePage()
    await replay.armPage(page)
    page.step
      .mockResolvedValueOnce({ seen: true, settled: true, doc: PAGE_DOC })
      .mockResolvedValueOnce({ seen: true, settled: false, doc: PAGE_DOC })
    await replay.beforeCommand('getText')
    expect(notes).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('still had handlers reading a body')
    )
  })

  it('finds a command past rows the recording did not place, and releases nothing for one it never ran', async () => {
    const replay = new OrderedReplay(RACE, log)
    const { page, steps } = fakePage()
    await replay.armPage(page)
    replay.hold(held(SETTINGS, []))
    replay.hold(held(USER, []))
    await replay.beforeCommand('saveScreenshot')
    expect(steps).toEqual([])
    await replay.beforeCommand('click')
    expect(steps).toEqual([
      'fire timer',
      'expect answer /settings',
      'settle answer /settings'
    ])
  })

  it('skips and notes a request the page never makes, and answers what is still held at the test end', async () => {
    vi.useFakeTimers()
    try {
      const notes = vi.fn()
      const replay = new OrderedReplay(RACE, notes)
      const { page } = fakePage()
      await replay.armPage(page)
      const sent: string[] = []
      replay.hold(held(USER, sent))
      const releasing = replay.beforeCommand('click')
      await vi.advanceTimersByTimeAsync(2000)
      await releasing
      expect(notes).toHaveBeenCalledWith(
        'warn',
        expect.stringContaining(
          'skipped answer GET http://127.0.0.1:4570/settings: the page never made the request'
        )
      )
      replay.releaseHeld()
      expect(sent).toEqual(['answer /user'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves releaseHeld once the answers it started are sent', async () => {
    const replay = new OrderedReplay(RACE, log)
    let sent = false
    replay.hold({
      ...held(USER, []),
      answer: () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            sent = true
            resolve()
          }, 20)
        )
    })
    await replay.releaseHeld()
    expect(sent).toBe(true)
  })

  it('fails a request the recording saw fail', async () => {
    const failed: OrderEvent = { ...answer(1, USER), kind: 'answer-failed' }
    const replay = new OrderedReplay(
      {
        events: [failed],
        commands: [{ command: 'getText', pageSeq: { doc: DOC, seq: 1 } }]
      },
      log
    )
    const { page } = fakePage()
    await replay.armPage(page)
    const sent: string[] = []
    replay.hold(held(USER, sent))
    await replay.beforeCommand('getText')
    expect(sent).toEqual(['fail /user'])
  })

  it('follows the page to its next document, and skips what a document it left still had to see', async () => {
    const notes = vi.fn()
    const NEXT = DOC + 9000
    const replay = new OrderedReplay(
      {
        events: [timer(1, 0), answer(2, USER), { ...timer(1, 0), doc: NEXT }],
        commands: [
          { command: 'click', pageSeq: { doc: DOC, seq: 1 } },
          { command: 'getTitle', pageSeq: { doc: NEXT, seq: 1 } }
        ]
      },
      notes
    )
    let pageDoc = PAGE_DOC
    const { page, steps } = fakePage(() => pageDoc)
    await replay.armPage(page)
    const sent: string[] = []
    await replay.beforeCommand('click')
    expect(steps).toEqual(['fire timer'])
    // The click navigated before /user was answered: its request is still held and is let go, not left waiting.
    replay.hold(held(USER, sent))
    pageDoc = PAGE_DOC + 1
    await replay.beforeCommand('getTitle')
    expect(steps).toEqual(['fire timer', 'fire timer'])
    expect(sent).toEqual(['answer /user'])
    expect(notes).toHaveBeenCalledWith(
      'warn',
      'ordered replay: skipped answer GET http://127.0.0.1:4570/user: its page was left'
    )
  })

  it('notes an event the page reports it did not see', async () => {
    const notes = vi.fn()
    const replay = new OrderedReplay(
      {
        events: [timer(1, 3)],
        commands: [{ command: 'getText', pageSeq: { doc: DOC, seq: 1 } }]
      },
      notes
    )
    const { page } = fakePage()
    await replay.armPage(page)
    page.step
      .mockResolvedValueOnce({ seen: true, settled: true, doc: PAGE_DOC })
      .mockResolvedValueOnce({ seen: false, settled: false, doc: PAGE_DOC })
    await replay.beforeCommand('getText')
    await replay.stop()
    expect(notes).toHaveBeenCalledWith(
      'warn',
      'ordered replay: skipped timer 3: the page did not see it'
    )
    expect(notes).toHaveBeenCalledWith(
      'info',
      'ordered replay: released 0 recorded event(s) in order, skipped 1 the replay did not reach'
    )
  })

  it('replays nothing in order when the page cannot be prepared', async () => {
    const notes = vi.fn()
    const replay = new OrderedReplay(RACE, notes)
    const { page } = fakePage()
    page.addPreloadScript.mockRejectedValueOnce(new Error('no BiDi'))
    expect(await replay.armPage(page)).toBe(false)
    expect(notes).toHaveBeenCalledWith(
      'warn',
      expect.stringContaining('could not prepare the page (no BiDi)')
    )
  })
})
