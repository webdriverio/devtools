import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  configureOrderRecording,
  orderedReplay,
  prepareReplayPages,
  type OrderedReplay,
  type OrderPage
} from '@wdio/devtools-core'
import { ORDER_MARK_EXPRESSION } from '@wdio/devtools-shared'

import type {
  CommandCaptureMeta,
  CommandLog,
  NightwatchBrowser,
  OpenWait,
  PendingCommand
} from '../src/types.js'

const { webdriverExecute } = vi.hoisted(() => ({
  webdriverExecute: vi.fn()
}))
vi.mock('../src/helpers/webdriverHttp.js', () => ({ webdriverExecute }))
// Mocked where core keeps its process's replay, so core's own command helpers run against it.
vi.mock('../../core/src/network-replay.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  orderedReplay: vi.fn(() => undefined),
  prepareReplayPages: vi.fn(async () => undefined)
}))
vi.mock('../src/helpers/utils.js', () => ({
  getCallSourceFromStack: () => ({
    filePath: '/tests/spec.js',
    callSource: '/tests/spec.js:9'
  })
}))

import { BrowserProxy } from '../src/helpers/browserProxy.js'
import {
  isPageScript,
  markBeforeCommand,
  markWhereReturned,
  prepareReplaySession,
  runPageScript
} from '../src/helpers/order-mark.js'
import type { SessionCapturer } from '../src/session.js'
import type { TestManager } from '../src/helpers/testManager.js'

const MARK = { doc: 1_796_000_000_000, seq: 3 }
const PAGE = { isNativeAppSession: false }

/** A browser whose queue runs each perform callback, then the command queued after it, in order. */
function queuedBrowser() {
  const queue: (() => unknown)[] = []
  const browser = {
    perform: vi.fn((callback: () => unknown) => queue.push(callback))
  } as unknown as NightwatchBrowser & { perform: ReturnType<typeof vi.fn> } // A browser stub: perform only
  const run = async (command: () => unknown) => {
    queue.push(command)
    for (const step of queue.splice(0)) {
      await step()
    }
  }
  return { browser, run }
}

function pending(overrides: Partial<PendingCommand> = {}): PendingCommand {
  return {
    methodName: 'click',
    logArgs: ['#continue'],
    cmdSig: 'click#continue',
    callSource: 'spec.js:3',
    hasUserSource: true,
    userCallback: null,
    invokedAt: 1,
    sequence: 0,
    testUid: 't1',
    ...overrides
  }
}

afterEach(() => {
  configureOrderRecording(false)
  webdriverExecute.mockReset()
  vi.mocked(orderedReplay).mockReturnValue(undefined)
  vi.clearAllMocks()
})

/** An ordered replay running in this process, with the scheduler calls it gets; the scheduler itself is core's, tested there. */
function replaying() {
  const ordered = {
    beforeCommand: vi.fn(
      async (_command: string, onPlaced?: () => Promise<void>) => {
        await onPlaced?.()
      }
    ),
    whileWaiting: vi.fn(async () => {}),
    passThrough: vi.fn((_on: boolean) => {}),
    releaseHeld: vi.fn(),
    recordedWhereItReturned: vi.fn(() => true)
  }
  vi.mocked(orderedReplay).mockReturnValue(
    ordered as unknown as OrderedReplay // only the calls the command helpers make
  )
  return ordered
}

describe('markBeforeCommand', () => {
  it("reads the page's mark in the queue just before the command, not when the test queued it", async () => {
    configureOrderRecording(true)
    const reads: string[] = []
    webdriverExecute.mockImplementation(async () => {
      reads.push('mark')
      return MARK
    })
    const { browser, run } = queuedBrowser()
    const cmd = pending()
    markBeforeCommand(browser, cmd, PAGE)
    expect(webdriverExecute).not.toHaveBeenCalled()
    await run(() => reads.push('click'))
    expect(reads).toEqual(['mark', 'click'])
    expect(webdriverExecute).toHaveBeenCalledWith(
      browser,
      ORDER_MARK_EXPRESSION
    )
    expect(cmd.pageSeq).toEqual(MARK)
  })

  it("puts the mark on a wait's running row, which its close sends", async () => {
    configureOrderRecording(true)
    webdriverExecute.mockResolvedValue(MARK)
    const { browser, run } = queuedBrowser()
    const wait = { row: {} as CommandLog } as OpenWait
    const cmd = pending({ methodName: 'waitUntil', wait })
    markBeforeCommand(browser, cmd, PAGE)
    await run(() => undefined)
    expect(wait.row.pageSeq).toEqual(MARK)
  })

  it('leaves the command unmarked when the page gives no mark', async () => {
    configureOrderRecording(true)
    webdriverExecute.mockResolvedValue(null)
    const { browser, run } = queuedBrowser()
    const cmd = pending()
    markBeforeCommand(browser, cmd, PAGE)
    await run(() => undefined)
    expect(cmd.pageSeq).toBeUndefined()
  })

  it('queues nothing without recordOrder, on a native app, for an alert, or for a call Nightwatch issued itself', () => {
    const { browser } = queuedBrowser()
    markBeforeCommand(browser, pending(), PAGE)
    configureOrderRecording(true)
    markBeforeCommand(browser, pending(), { isNativeAppSession: true })
    markBeforeCommand(browser, pending({ methodName: 'acceptAlert' }), PAGE)
    markBeforeCommand(browser, pending({ hasUserSource: false }), PAGE)
    markBeforeCommand(browser, pending({ methodName: 'pause' }), PAGE)
    expect(browser.perform).not.toHaveBeenCalled()
  })
})

describe('markBeforeCommand in an ordered replay', () => {
  it('releases the recorded events in the queue just before the command, and reads no mark when not recording', async () => {
    const ordered = replaying()
    const steps: string[] = []
    ordered.beforeCommand.mockImplementation(async (command, onPlaced) => {
      steps.push(`release before ${command}`)
      await onPlaced?.()
    })
    const { browser, run } = queuedBrowser()
    markBeforeCommand(browser, pending(), PAGE)
    await run(() => steps.push('click'))
    expect(steps).toEqual(['release before click', 'click'])
    expect(ordered.whileWaiting).not.toHaveBeenCalled()
    expect(webdriverExecute).not.toHaveBeenCalled()
  })

  it("reads a wait's mark at its place, then releases what the page saw while it ran", async () => {
    const ordered = replaying()
    configureOrderRecording(true)
    const steps: string[] = []
    ordered.beforeCommand.mockImplementation(async (_command, onPlaced) => {
      steps.push('release')
      await onPlaced?.()
    })
    ordered.whileWaiting.mockImplementation(async () => {
      steps.push('release while waiting')
    })
    webdriverExecute.mockImplementation(async () => {
      steps.push('mark')
      return MARK
    })
    const { browser, run } = queuedBrowser()
    const wait = { row: {} as CommandLog } as OpenWait
    markBeforeCommand(
      browser,
      pending({ methodName: 'waitForElementVisible', wait }),
      PAGE
    )
    await run(() => undefined)
    expect(ordered.beforeCommand).toHaveBeenCalledWith(
      'waitForElementVisible',
      expect.any(Function)
    )
    expect(steps).toEqual(['release', 'mark', 'release while waiting'])
  })

  it("gives an element read what the page saw while Nightwatch's lookup retried, since nothing else releases it", async () => {
    const ordered = replaying()
    const steps: string[] = []
    ordered.beforeCommand.mockImplementation(async () => {
      steps.push('release')
    })
    ordered.whileWaiting.mockImplementation(async () => {
      steps.push('release while waiting')
    })
    const { browser, run } = queuedBrowser()
    markBeforeCommand(
      browser,
      pending({ methodName: 'getText', logArgs: ['#late'] }),
      PAGE
    )
    await run(() => steps.push('getText'))
    expect(steps).toEqual(['release', 'release while waiting', 'getText'])

    // An older recording noted no end for the read: it is not moved past what it read.
    ordered.recordedWhereItReturned.mockReturnValue(false)
    markBeforeCommand(
      browser,
      pending({ methodName: 'getText', logArgs: ['#status'] }),
      PAGE
    )
    await run(() => steps.push('getText'))
    expect(steps.slice(3)).toEqual(['release', 'getText'])
  })

  it('notes where the page was when an element read returned, recording, and nothing for other commands', async () => {
    configureOrderRecording(true)
    const end = { doc: MARK.doc, seq: 5 }
    webdriverExecute.mockResolvedValue(end)
    const browser = {} as NightwatchBrowser
    const read = pending({ methodName: 'getText', pageSeq: MARK })
    await markWhereReturned(browser, read)
    expect(read.pageSeqEnd).toEqual(end)
    expect(
      markWhereReturned(browser, pending({ pageSeq: MARK }))
    ).toBeUndefined()
    expect(
      markWhereReturned(browser, pending({ methodName: 'getText' }))
    ).toBeUndefined()
    configureOrderRecording(false)
    expect(
      markWhereReturned(
        browser,
        pending({ methodName: 'getText', pageSeq: MARK })
      )
    ).toBeUndefined()
  })

  it('leaves what a waitUntil waited on to its polls, each placed at its own release and then given what it waited on', async () => {
    const ordered = replaying()
    const steps: string[] = []
    let released = 0
    ordered.beforeCommand.mockImplementation(async (command, onPlaced) => {
      steps.push(`release before ${command}`)
      released = Date.now()
      await onPlaced?.()
    })
    let whileWaitingAt = 0
    ordered.whileWaiting.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      whileWaitingAt = Date.now()
      steps.push('release while waiting')
    })
    const { browser, run } = queuedBrowser()
    const wait = { row: {} as CommandLog } as OpenWait
    markBeforeCommand(browser, pending({ methodName: 'waitUntil', wait }), PAGE)
    const poll = pending({ methodName: 'isEnabled', parent: wait })
    markBeforeCommand(browser, poll, PAGE)
    await run(() => undefined)
    expect(steps).toEqual([
      'release before waitUntil',
      'release before isEnabled',
      'release while waiting'
    ])
    // The poll's row starts after what came before it and before what came in while it polled, as recorded.
    expect(poll.placedAt).toBeGreaterThanOrEqual(released)
    expect(poll.placedAt).toBeLessThan(whileWaitingAt)
  })
})

describe('a placed command row start', () => {
  it('moves to when its place was taken, on the command and on a running wait row, in a replay and a recording', async () => {
    for (const replay of [true, false]) {
      configureOrderRecording(!replay)
      const ordered = replay ? replaying() : undefined
      let placedAt = 0
      const settle = async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        placedAt = Date.now()
      }
      ordered?.beforeCommand.mockImplementation(async (_command, onPlaced) => {
        await settle()
        await onPlaced?.()
      })
      webdriverExecute.mockImplementation(async () => {
        await settle()
        return MARK
      })
      const { browser, run } = queuedBrowser()
      const wait = { row: { startTime: 1 } as CommandLog } as OpenWait
      const cmd = pending({ methodName: 'waitUntil', wait, invokedAt: 1 })
      markBeforeCommand(browser, cmd, PAGE)
      await run(() => undefined)
      expect(cmd.placedAt).toBeGreaterThanOrEqual(placedAt)
      expect(wait.row.startTime).toBe(cmd.placedAt)
      vi.mocked(orderedReplay).mockReturnValue(undefined)
    }
  })
})

describe('runPageScript', () => {
  it("answers a test script's page requests at once only while the script runs, through performs on either side", async () => {
    const { passThrough } = replaying()
    const { browser, run } = queuedBrowser()
    const steps: string[] = []
    const queue = browser.perform as unknown as (cb: () => unknown) => void // the stub's perform, queued like a command
    runPageScript(browser, 'executeAsync', () =>
      queue(() =>
        steps.push(`script with passThrough ${passThrough.mock.lastCall?.[0]}`)
      )
    )
    await run(() => undefined)
    expect(steps).toEqual(['script with passThrough true'])
    expect(passThrough).toHaveBeenLastCalledWith(false)
  })

  it('only runs the script outside an ordered replay', () => {
    const { browser } = queuedBrowser()
    expect(runPageScript(browser, 'execute', () => 'ran')).toBe('ran')
    expect(browser.perform).not.toHaveBeenCalled()
  })

  it('covers only the script commands the proxy leaves unwrapped', () => {
    expect(isPageScript('execute')).toBe(true)
    expect(isPageScript('executeAsync')).toBe(true)
    expect(isPageScript('executeAsyncScript')).toBe(false)
    expect(isPageScript('click')).toBe(false)
  })
})

describe('prepareReplaySession', () => {
  it("readies the replay with a page over the session's driver, its steps sent over the raw transport", async () => {
    webdriverExecute.mockResolvedValue({ doc: 2, seen: true, settled: true })
    const driver = {}
    const browser = { driver } as unknown as NightwatchBrowser // A browser stub: its driver only
    await prepareReplaySession(browser)
    const page = vi.mocked(prepareReplayPages).mock.calls[0][0] as OrderPage
    const step = {
      step: 'fire' as const,
      event: { doc: 1, seq: 1, t: 0, kind: 'timer' as const },
      doc: 2
    }
    expect(await page.step(step)).toEqual({ doc: 2, seen: true, settled: true })
    expect(webdriverExecute).toHaveBeenCalledWith(
      browser,
      expect.stringContaining('orderReplay'),
      [step]
    )
  })

  it('does nothing for a browser without a driver', async () => {
    await prepareReplaySession({} as NightwatchBrowser)
    expect(prepareReplayPages).not.toHaveBeenCalled()
  })
})

describe('BrowserProxy in an ordered replay', () => {
  it("answers a wrapped script command's page requests at once until its result arrives, though the recording did not place it", async () => {
    const { passThrough } = replaying()
    const queue: (() => unknown)[] = []
    const browser = {
      perform: (callback: () => unknown) => queue.push(callback),
      executeAsyncScript: (...args: unknown[]) => {
        const done = args[args.length - 1] as (result: unknown) => void
        queue.push(() => done({ value: null }))
      }
    } as unknown as NightwatchBrowser // A browser stub: perform and one wrapped script command only
    const capturer = {
      traceMode: 'trace',
      isNativeAppSession: false,
      commandsLog: [],
      captureCommand: vi.fn(async () => true),
      sendCommand: vi.fn(),
      takeScreenshotViaHttp: vi.fn(async () => null),
      captureTrace: vi.fn(async () => {}),
      anchorAfterNavigation: vi.fn(async () => {}),
      snapshotCaptures: [],
      nativeNetwork: { forward: vi.fn(async () => {}) }
    } as unknown as SessionCapturer // A capturer stub: only what a captured command reaches
    const testManager = {
      detectTestBoundary: vi.fn(() => ''),
      startTestIfPending: vi.fn(),
      runningTest: vi.fn(() => undefined)
    } as unknown as TestManager // A test manager stub: only what the proxy calls
    new BrowserProxy(capturer, testManager, () => ({
      uid: 't1'
    })).wrapBrowserCommands(browser)
    ;(
      browser as unknown as { executeAsyncScript: (s: string) => void }
    ).executeAsyncScript('done()') // installed by the proxy
    for (const step of queue.splice(0)) {
      await step()
    }
    expect(passThrough.mock.calls.map(([on]) => on)).toEqual([true, false])
  })
})

describe('BrowserProxy with recordOrder', () => {
  /** A browser whose commands run off a queue, as Nightwatch's do: each call is queued, and its callback fires when the queue reaches it. */
  function queueingBrowser() {
    const queue: (() => unknown)[] = []
    const browser = {
      perform: (callback: () => unknown) => queue.push(callback),
      click: (...args: unknown[]) => {
        const done = args[args.length - 1] as (result: unknown) => void
        queue.push(() => done({ value: null }))
      }
    } as unknown as NightwatchBrowser // A browser stub: perform and click only
    const drain = async () => {
      for (const step of queue.splice(0)) {
        await step()
      }
    }
    return { browser, drain }
  }

  it("puts the mark read just before the command on the command's row", async () => {
    configureOrderRecording(true)
    webdriverExecute.mockResolvedValue(MARK)
    const rows: CommandCaptureMeta[] = []
    const capturer = {
      traceMode: 'trace',
      isNativeAppSession: false,
      commandsLog: [],
      captureCommand: vi.fn(
        async (
          _c: string,
          _a: unknown[],
          _r: unknown,
          _e: unknown,
          meta: CommandCaptureMeta
        ) => {
          rows.push(meta)
          return true
        }
      ),
      sendCommand: vi.fn(),
      takeScreenshotViaHttp: vi.fn(async () => null),
      captureTrace: vi.fn(async () => {}),
      anchorAfterNavigation: vi.fn(async () => {}),
      snapshotCaptures: [],
      nativeNetwork: { forward: vi.fn(async () => {}) }
    } as unknown as SessionCapturer // A capturer stub: only what a captured click reaches
    const testManager = {
      detectTestBoundary: vi.fn(() => ''),
      startTestIfPending: vi.fn(),
      runningTest: vi.fn(() => undefined)
    } as unknown as TestManager // A test manager stub: only what the proxy calls
    const proxy = new BrowserProxy(capturer, testManager, () => ({
      uid: 't1'
    }))
    const { browser, drain } = queueingBrowser()
    proxy.wrapBrowserCommands(browser)

    ;(browser as unknown as { click: (s: string) => void }).click('#continue') // The proxy installs click as a dynamic command
    await drain()

    expect(rows).toHaveLength(1)
    expect(rows[0].pageSeq).toEqual(MARK)
  })
})
