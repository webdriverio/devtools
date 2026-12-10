import { afterEach, describe, expect, it, vi } from 'vitest'
import { configureOrderRecording } from '@wdio/devtools-core'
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
vi.mock('../src/helpers/utils.js', () => ({
  getCallSourceFromStack: () => ({
    filePath: '/tests/spec.js',
    callSource: '/tests/spec.js:9'
  })
}))

import { BrowserProxy } from '../src/helpers/browserProxy.js'
import { markBeforeCommand } from '../src/helpers/order-mark.js'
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
})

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
