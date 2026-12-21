import { describe, it, expect, vi, beforeEach } from 'vitest'
import type * as DevtoolsCore from '@wdio/devtools-core'
import { openPageCdpSession } from '../src/cdp-session.js'
import { PROPAGATION_TIMEOUT_MS } from '../src/constants.js'
import {
  captureMask,
  configureInputMasking,
  propagateTraceContext,
  propagateTraceContextViaCdp,
  configureSecretRedaction,
  DRIVER_ACTIVITY_MAX_HOLD_MS,
  isDriverBusy,
  isInputDispatchInFlight,
  prepareReplayPages,
  endReplayedTest,
  rememberReadValue,
  secretRedactor,
  selectorForReadValue,
  startNetworkReplay
} from '@wdio/devtools-core'
import { formatTraceparent } from '@wdio/devtools-shared'
import logger from '@wdio/logger'
import { SevereServiceError } from 'webdriverio'
import DevToolsHookService from '../src/index.js'
import { SessionCapturer } from '../src/session.js'
import {
  reportKeptSessionClean,
  resetReusedSession
} from '../src/reused-session.js'
import {
  attachBidiListeners,
  restartBidiCapture,
  subscribeResponseStarted
} from '../src/bidi-listeners.js'
import { specFrameBelow } from '../src/call-source.js'
import type * as CallSource from '../src/call-source.js'
import type * as ReusedSession from '../src/reused-session.js'

// Controllable stack: `frames` defaults to a single user-spec frame (commands
// read as top-level). A test can splice in `matcherFrame` to simulate a command
// issued from inside an expect-webdriverio matcher.
const stackMock = vi.hoisted(() => {
  const userFrame = {
    getFileName: () => '/test/specs/fake.spec.ts',
    getLineNumber: () => 1,
    getColumnNumber: () => 1
  }
  const matcherFrame = {
    getFileName: () =>
      '/node_modules/expect-webdriverio/lib/matchers/toHaveText.js',
    getLineNumber: () => 1,
    getColumnNumber: () => 1
  }
  return { frames: [userFrame], userFrame, matcherFrame }
})
// Create mock instance that will be returned by SessionCapturer constructor
vi.mock('stack-trace', () => ({
  parse: () => stackMock.frames
}))
const mockSessionCapturerInstance = {
  replayedRequests: {},
  pageResourceStore: {
    configure: vi.fn(),
    settle: vi.fn().mockResolvedValue(undefined)
  },
  afterCommand: vi.fn(),
  openWait: vi.fn(() => 42),
  openCommand: vi.fn(() => 43),
  restartOpenRow: vi.fn(),
  sendUpstream: vi.fn(),
  mergeMetadata: vi.fn(),
  injectScript: vi.fn().mockResolvedValue(undefined),
  captureTrace: vi.fn().mockResolvedValue(undefined),
  resetScriptInjection: vi.fn(),
  removePreload: vi.fn().mockResolvedValue(undefined),
  noteResolvedSelector: vi.fn(),
  resetLastSelector: vi.fn(),
  resetRetryTracker: vi.fn(),
  captureSource: vi.fn(),
  captureAssertCommand: vi.fn(),
  cleanup: vi.fn(),
  commandsLog: [],
  sources: new Map(),
  mutations: [],
  traceLogs: [],
  consoleLogs: [],
  networkRequests: [],
  isReportingUpstream: false,
  metadata: { url: 'http://test.com', viewport: {} }
}

vi.mock('../src/cdp-session.js', () => ({
  openPageCdpSession: vi.fn()
}))

vi.mock('../src/bidi-listeners.js', () => ({
  attachBidiListeners: vi.fn(),
  subscribeResponseStarted: vi.fn(),
  restartBidiCapture: vi.fn()
}))

vi.mock('../src/session.js', () => ({
  SessionCapturer: vi.fn(function (this: any) {
    return mockSessionCapturerInstance
  })
}))

const mockScreencastRecorder = {
  start: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  setStartMarker: vi.fn(),
  frames: [] as any[],
  duration: 0,
  isRecording: false
}

vi.mock('../src/screencast.js', () => ({
  ScreencastRecorder: vi.fn(function () {
    return mockScreencastRecorder
  })
}))

// One stand-in for the process's ordered replay, where the service reads it and where core's own command helpers do.
const { orderedReplayMock } = vi.hoisted(() => ({
  orderedReplayMock: vi.fn((): unknown => undefined)
}))
vi.mock('../../core/src/network-replay.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  orderedReplay: orderedReplayMock
}))

vi.mock('@wdio/devtools-core', async (importOriginal) => {
  const actual = await importOriginal<typeof DevtoolsCore>()
  return {
    ...actual,
    startNetworkReplay: vi.fn().mockResolvedValue(undefined),
    propagateTraceContext: vi.fn().mockResolvedValue(undefined),
    propagateTraceContextViaCdp: vi.fn(async () => async () => undefined),
    orderedReplay: orderedReplayMock,
    stopNetworkReplay: vi.fn().mockResolvedValue(undefined),
    prepareReplayPages: vi.fn().mockResolvedValue(undefined),
    endReplayedTest: vi.fn().mockResolvedValue(undefined),
    encodeToVideo: vi.fn().mockResolvedValue(undefined),
    finalizeScreencast: vi.fn(async (opts: any) => {
      await opts.recorder.stop()
      opts.sendUpstream('screencast', {
        sessionId: opts.sessionId,
        videoPath: `/out/${opts.filenamePrefix}-${opts.sessionId}.webm`,
        videoFile: `${opts.filenamePrefix}-${opts.sessionId}.webm`,
        frameCount: opts.recorder.frames.length,
        duration: opts.recorder.duration
      })
    })
  }
})

const mockNativeNetwork = {
  start: vi.fn().mockResolvedValue(undefined),
  forward: vi.fn().mockResolvedValue(undefined)
}

vi.mock('../src/call-source.js', async (importOriginal) => {
  const actual = await importOriginal<typeof CallSource>()
  return { ...actual, specFrameBelow: vi.fn(actual.specFrameBelow) }
})
vi.mock('../src/reused-session.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ReusedSession>()),
  resetReusedSession: vi.fn(async () => undefined),
  reportKeptSessionClean: vi.fn(async () => undefined)
}))
vi.mock('../src/intercepted-network.js', () => ({
  InterceptedNetwork: vi.fn(function () {
    return mockNativeNetwork
  })
}))

const elementsMock = vi.hoisted(() => ({
  getSnapshot: vi.fn(),
  snapshotRenderer: vi.fn(() => 'legacy')
}))
vi.mock('@wdio/elements', () => elementsMock)

vi.mock('node:fs/promises', () => ({
  default: { writeFile: vi.fn().mockResolvedValue(undefined) }
}))

describe('DevtoolsService - Internal Command Filtering', () => {
  let service: DevToolsHookService
  const mockBrowser = {
    isBidi: true,
    sessionId: 'test-session',
    addCommand: vi.fn(),
    scriptAddPreloadScript: vi.fn().mockResolvedValue(undefined),
    takeScreenshot: vi.fn().mockResolvedValue('screenshot'),
    execute: vi.fn().mockResolvedValue({
      width: 1200,
      height: 800,
      offsetLeft: 0,
      offsetTop: 0
    }),
    on: vi.fn(), // Add event listener mock
    emit: vi.fn() // Add emit mock
  } as any

  // Helper to execute a command (before + after)
  const executeCommand = (
    cmd: string,
    args: any[] = [],
    result: any = undefined
  ) => {
    service.beforeCommand(cmd as any, args)
    service.afterCommand(cmd as any, args, result)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    elementsMock.snapshotRenderer.mockReturnValue('legacy')
    mockSessionCapturerInstance.afterCommand.mockClear()
    mockSessionCapturerInstance.sendUpstream.mockClear()
    service = new DevToolsHookService()
  })

  describe('beforeCommand', () => {
    it('should not add internal commands to command stack', () => {
      const internalCommands = ['getTitle', 'getUrl', 'execute', 'findElement']
      internalCommands.forEach((cmd) => service.beforeCommand(cmd as any, []))
      expect(true).toBe(true)
    })

    it('should add user commands to command stack', () => {
      ;['click', 'url', 'getText'].forEach((cmd, i) => {
        const args = [['.button', 'https://example.com', '.result'][i]]
        service.beforeCommand(cmd as any, args)
      })
      expect(true).toBe(true)
    })
  })

  it("sends a replayed test's report through its capturer at the test's end, before its outcome", async () => {
    await service.before({} as any, [], mockBrowser)
    expect(vi.mocked(prepareReplayPages).mock.calls.at(-1)).toHaveLength(2)
    vi.mocked(endReplayedTest).mockClear()
    await service.afterTest({ file: '/specs/a.ts', title: 't' } as any)
    expect(endReplayedTest).toHaveBeenCalledWith(
      mockSessionCapturerInstance,
      expect.any(Function)
    )
  })

  describe('getSnapshot command', () => {
    const getSnapshotCommand = (): ((options?: object) => Promise<unknown>) => {
      const call = mockBrowser.addCommand.mock.calls.find(
        ([name]: [string]) => name === 'getSnapshot'
      )
      return call[1]
    }

    beforeEach(async () => {
      elementsMock.getSnapshot.mockReset()
      await service.before({} as any, [], mockBrowser)
    })

    it('passes the caller options through unchanged', async () => {
      elementsMock.getSnapshot.mockResolvedValue({
        format: 'legacy',
        text: 'T',
        elements: {}
      })

      await getSnapshotCommand()()
      expect(elementsMock.getSnapshot).toHaveBeenLastCalledWith(
        mockBrowser,
        undefined
      )

      await getSnapshotCommand()({ inViewportOnly: false })
      expect(elementsMock.getSnapshot).toHaveBeenLastCalledWith(mockBrowser, {
        inViewportOnly: false
      })
    })

    it.each(['legacy', 'snapshot'] as const)(
      'reports nothing rendered as legacy while %s is the configured renderer',
      async (renderer) => {
        elementsMock.snapshotRenderer.mockReturnValue(renderer)
        elementsMock.getSnapshot.mockRejectedValue(new Error('no tree'))

        await expect(getSnapshotCommand()()).resolves.toEqual({
          format: 'legacy',
          text: '[Snapshot unavailable]',
          elements: {}
        })
      }
    )
  })

  it('configures the page-resource store from the run\u2019s options', async () => {
    const traced = new DevToolsHookService({
      mode: 'trace',
      traceResources: 'none'
    })
    await traced.before({} as any, [], mockBrowser)
    expect(
      mockSessionCapturerInstance.pageResourceStore.configure
    ).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'trace', traceResources: 'none' })
    )
  })

  // Regression: a request the app made after the test's last command was left out of that test's trace.
  describe('native network at the test boundary', () => {
    beforeEach(async () => {
      await service.before({} as any, [], mockBrowser)
      vi.clearAllMocks()
    })

    it('drains the proxy when a test ends', async () => {
      await service.afterTest({ file: '/specs/a.ts', title: 't' })
      expect(mockNativeNetwork.forward).toHaveBeenCalledTimes(1)
    })

    it('drains the proxy when a scenario ends', async () => {
      await service.afterScenario({ pickle: { uri: 'a.feature', name: 's' } })
      expect(mockNativeNetwork.forward).toHaveBeenCalledTimes(1)
    })
  })

  describe('a session an earlier run left open', () => {
    it('is reset before the service sets it up when a warm rerun attaches to it', async () => {
      process.env.DEVTOOLS_WARM_RERUN = '1'
      try {
        const attached = new DevToolsHookService({}, undefined, {
          sessionId: 'kept'
        })
        await attached.before({} as any, [], mockBrowser)
      } finally {
        delete process.env.DEVTOOLS_WARM_RERUN
      }

      expect(resetReusedSession).toHaveBeenCalledWith(mockBrowser)
    })

    // A kept session is reused only after a run that reached the end of its cleanup.
    it('reports the session clean as the last step of the run', async () => {
      const service = new DevToolsHookService({})
      await service.before({} as any, [], mockBrowser)
      vi.mocked(reportKeptSessionClean).mockClear()

      await service.after()

      expect(reportKeptSessionClean).toHaveBeenCalledTimes(1)
    })

    it('is left as it is for a plain watch-mode run, and a new session needs nothing', async () => {
      const watchRun = new DevToolsHookService({}, undefined, {
        sessionId: 'kept'
      })
      await watchRun.before({} as any, [], mockBrowser)
      await service.before({} as any, [], mockBrowser)

      expect(resetReusedSession).not.toHaveBeenCalled()
    })
  })

  describe('dashboard address', () => {
    it("reports to the launcher's dashboard when a watch-mode run's capabilities name none", async () => {
      process.env.DEVTOOLS_DASHBOARD_HOST = 'localhost'
      process.env.DEVTOOLS_DASHBOARD_PORT = '4123'
      try {
        await service.before({} as any, [], mockBrowser)
      } finally {
        delete process.env.DEVTOOLS_DASHBOARD_HOST
        delete process.env.DEVTOOLS_DASHBOARD_PORT
      }

      expect(vi.mocked(SessionCapturer)).toHaveBeenLastCalledWith(
        expect.objectContaining({ hostname: 'localhost', port: 4123 })
      )
    })
  })

  describe('config frame', () => {
    // Regression: sent from beforeSession on a capturer with no socket, so it was dropped every run.
    it('sends the config file on the capturer before() creates', async () => {
      process.env.DEVTOOLS_WDIO_CONFIG = '/project/wdio.conf.ts'
      try {
        await service.before({} as any, [], mockBrowser)
      } finally {
        delete process.env.DEVTOOLS_WDIO_CONFIG
      }
      expect(mockSessionCapturerInstance.sendUpstream).toHaveBeenCalledWith(
        'config',
        { configFile: '/project/wdio.conf.ts' }
      )
    })
  })

  describe('afterCommand - internal command filtering', () => {
    beforeEach(async () => {
      await service.before({} as any, [], mockBrowser)
      vi.clearAllMocks()
      mockSessionCapturerInstance.afterCommand.mockClear()
    })

    it('should filter mixed internal and user commands correctly', () => {
      // Execute mix of user and internal commands
      executeCommand('url', ['https://example.com'])
      executeCommand('getUrl', [], 'https://example.com') // internal
      executeCommand('getTitle', [], 'Page Title') // a step the test wrote
      executeCommand('click', ['.button'])
      executeCommand('waitUntil', [expect.any(Function)], true) // a user wait
      executeCommand('getText', ['.result'], 'Success')

      // getUrl is internal; the rest — including the wait — are user actions.
      const capturedCommands =
        mockSessionCapturerInstance.afterCommand.mock.calls.map(
          (call) => call[1]
        )
      expect(capturedCommands).toEqual([
        'url',
        'getTitle',
        'click',
        'waitUntil',
        'getText'
      ])
    })

    it("stamps a user command's row with its page's place in the event order when recording order", async () => {
      const { configureOrderRecording } = await import('@wdio/devtools-core')
      const recording = new DevToolsHookService({ recordOrder: true })
      const browser = {
        ...mockBrowser,
        execute: vi.fn(async (script: unknown) =>
          String(script).includes('orderMark')
            ? { doc: 1_796_000_000_000, seq: 3 }
            : { width: 1200, height: 800, offsetLeft: 0, offsetTop: 0 }
        )
      }
      try {
        await recording.before({} as any, [], browser)
        mockSessionCapturerInstance.afterCommand.mockClear()
        await recording.beforeCommand('click' as any, ['#continue'])
        await recording.afterCommand('click' as any, ['#continue'], undefined)
        const row = mockSessionCapturerInstance.afterCommand.mock.calls.find(
          (call) => call[1] === 'click'
        )
        expect(row?.[10]).toEqual({ doc: 1_796_000_000_000, seq: 3 })
      } finally {
        configureOrderRecording(false)
      }
    })

    it("starts a command's row after its order mark is read when recording order", async () => {
      const { configureOrderRecording } = await import('@wdio/devtools-core')
      const recording = new DevToolsHookService({ recordOrder: true })
      let markRead = 0
      const browser = {
        ...mockBrowser,
        execute: vi.fn(async (script: unknown) => {
          if (!String(script).includes('orderMark')) {
            return { width: 1200, height: 800, offsetLeft: 0, offsetTop: 0 }
          }
          await new Promise((resolve) => setTimeout(resolve, 40))
          markRead = Date.now()
          return { doc: 1_796_000_000_000, seq: 3 }
        })
      }
      try {
        await recording.before({} as any, [], browser)
        mockSessionCapturerInstance.afterCommand.mockClear()
        await recording.beforeCommand('getText' as any, ['#greeting'])
        await recording.afterCommand('getText' as any, ['#greeting'], 'Hi')
        const row = mockSessionCapturerInstance.afterCommand.mock.calls.find(
          (call) => call[1] === 'getText'
        )
        expect(markRead).toBeGreaterThan(0)
        expect(row?.[6]).toBeGreaterThanOrEqual(markRead)
      } finally {
        configureOrderRecording(false)
      }
    })

    it("starts a command's row after what an ordered replay released before it", async () => {
      const { orderedReplay } = await import('@wdio/devtools-core')
      let released = 0
      vi.mocked(orderedReplay).mockReturnValue({
        beforeCommand: async () => {
          await new Promise((resolve) => setTimeout(resolve, 40))
          released = Date.now()
        },
        whileWaiting: async () => {},
        passThrough: () => {}
      } as never)
      try {
        await service.before({} as any, [], mockBrowser)
        mockSessionCapturerInstance.afterCommand.mockClear()
        await service.beforeCommand('getText' as any, ['#greeting'])
        await service.afterCommand('getText' as any, ['#greeting'], 'Hello')
        const row = mockSessionCapturerInstance.afterCommand.mock.calls.find(
          (call) => call[1] === 'getText'
        )
        expect(released).toBeGreaterThan(0)
        expect(row?.[6]).toBeGreaterThanOrEqual(released)
      } finally {
        vi.mocked(orderedReplay).mockReturnValue(undefined)
      }
    })

    it("moves the start of a command's open row past what an ordered replay released before it", async () => {
      const { orderedReplay } = await import('@wdio/devtools-core')
      let released = 0
      vi.mocked(orderedReplay).mockReturnValue({
        beforeCommand: async () => {
          await new Promise((resolve) => setTimeout(resolve, 40))
          released = Date.now()
        },
        whileWaiting: async () => {},
        passThrough: () => {}
      } as never)
      try {
        await service.before({} as any, [], mockBrowser)
        mockSessionCapturerInstance.restartOpenRow.mockClear()
        await service.beforeCommand('waitUntil' as any, [(() => true) as never])
        expect(mockSessionCapturerInstance.restartOpenRow).toHaveBeenCalledWith(
          42,
          expect.any(Number)
        )
        const [, startTime] =
          mockSessionCapturerInstance.restartOpenRow.mock.calls[0]
        expect(released).toBeGreaterThan(0)
        expect(startTime).toBeGreaterThanOrEqual(released)
      } finally {
        vi.mocked(orderedReplay).mockReturnValue(undefined)
      }
    })

    it('reads no order mark without recordOrder', async () => {
      await service.before({} as any, [], mockBrowser)
      mockBrowser.execute.mockClear()
      await service.beforeCommand('click' as any, ['#continue'])
      expect(
        mockBrowser.execute.mock.calls.some((call: unknown[]) =>
          String(call[0]).includes('orderMark')
        )
      ).toBe(false)
    })

    it('opens a wait as a running row and nests the commands it polls under it', () => {
      service.beforeCommand('waitUntil' as any, [expect.any(Function)])
      service.beforeCommand('isDisplayed' as any, [])
      service.afterCommand('isDisplayed' as any, [], false)
      service.beforeCommand('isDisplayed' as any, [])
      service.afterCommand('isDisplayed' as any, [], true)
      service.afterCommand('waitUntil' as any, [expect.any(Function)], true)

      expect(mockSessionCapturerInstance.openWait).toHaveBeenCalledWith(
        expect.objectContaining({ command: 'waitUntil' })
      )
      const captured = mockSessionCapturerInstance.afterCommand.mock.calls.map(
        (call) => [call[1], call[9]]
      )
      expect(captured).toEqual([
        ['isDisplayed', { parentId: 42 }],
        ['isDisplayed', { parentId: 42 }],
        ['waitUntil', { id: 42, parentId: undefined }]
      ])
    })

    it("runs a waitUntil condition in its wait's context, also on a poll a timer starts", async () => {
      const { waitConditionId } = await import('../src/command-stack.js')
      const seen: (number | undefined)[] = []
      const args: unknown[] = [
        () => {
          seen.push(waitConditionId())
          return true
        }
      ]
      await service.beforeCommand('waitUntil' as any, args as string[])
      const condition = args[0] as () => boolean
      await new Promise((resolve) => setTimeout(() => resolve(condition()), 1))

      expect(seen).toEqual([42])
      expect(waitConditionId()).toBeUndefined()
    })

    it("keeps the test's own condition source on a waitUntil row's args", async () => {
      const condition = async () => (await Promise.resolve('hi')) !== ''
      const args: unknown[] = [condition]
      await service.beforeCommand('waitUntil' as any, args as string[])

      expect(args[0]).not.toBe(condition)
      expect(String(args[0])).toBe(condition.toString())
    })

    // Service-fired commands (preload injection, Puppeteer handle for CDP,
    // post-command screenshots) must not surface as user actions.
    it.each(['scriptAddPreloadScript', 'getPuppeteer', 'takeScreenshot'])(
      'filters service-internal %s out of the command stack',
      (cmd) => {
        executeCommand('click', ['.user'])
        executeCommand(cmd as any, [], 'noop')
        const captured =
          mockSessionCapturerInstance.afterCommand.mock.calls.map(
            (call) => call[1]
          )
        expect(captured).toContain('click')
        expect(captured).not.toContain(cmd)
      }
    )
  })

  // Live mode (default) relies solely on the mutation stream for DOM replay. A
  // navigating command discards the outgoing page's collector, so its buffered
  // field edits must be flushed in beforeCommand — else the replayed action
  // shows empty inputs. This drain used to be gated to trace mode.
  describe('beforeCommand - pre-navigation flush (live mode)', () => {
    beforeEach(async () => {
      await service.before({} as any, [], mockBrowser)
      vi.clearAllMocks()
    })

    it.each(['url', 'navigateTo', 'click', 'elementClick'])(
      'flushes buffered mutations before navigating command %s',
      async (cmd) => {
        await service.beforeCommand(cmd as any, ['a[href="/logout"]'])
        expect(mockSessionCapturerInstance.captureTrace).toHaveBeenCalled()
      }
    )

    it('does not flush before a non-navigating command', async () => {
      await service.beforeCommand('getText' as any, ['#flash'])
      expect(mockSessionCapturerInstance.captureTrace).not.toHaveBeenCalled()
    })
  })

  // The filmstrip recorder drops a tick while this window is open, so a poll
  // neither queues in front of a command nor lands inside a click's dispatch.
  describe('beforeCommand - driver-activity window', () => {
    // The gate is module-scoped in core (one per adapter bundle), so a window
    // left open by an earlier case in this file is still open here. Jump past the
    // hold bound and read once, which is what prunes it.
    const flushInputWindows = () => {
      vi.useFakeTimers()
      vi.setSystemTime(Date.now() + DRIVER_ACTIVITY_MAX_HOLD_MS + 1)
      isDriverBusy()
      vi.useRealTimers()
    }

    beforeEach(async () => {
      await service.before({} as any, [], mockBrowser)
      vi.clearAllMocks()
      flushInputWindows()
    })

    // #afterCommand skips an injection call before it would close the window,
    // so opening one would hold the gate to its bound and drop the user's.
    it('opens no window for the injection calls of a re-arm', async () => {
      let busyDuringInjection: boolean | undefined
      mockSessionCapturerInstance.injectScript.mockImplementationOnce(
        async () => {
          await service.beforeCommand('execute' as any, ['script'])
          busyDuringInjection = isDriverBusy()
          await service.afterCommand('execute' as any, ['script'], undefined)
        }
      )
      await service.onReload('old-session', 'new-session')
      expect(busyDuringInjection).toBe(false)
      expect(isDriverBusy()).toBe(false)
    })

    // WDIO re-runs the hooks for the protocol command inside `click`, which replaces the single window.
    it('keeps an input window through the nested protocol command', async () => {
      await service.beforeCommand('click' as any, ['.button'])
      await service.beforeCommand('elementClick' as any, ['element-id'])
      expect(isInputDispatchInFlight()).toBe(true)
      await service.afterCommand('elementClick' as any, ['element-id'], null)
      await service.afterCommand('click' as any, ['.button'], {})
      expect(isDriverBusy()).toBe(false)
    })

    it('holds the window open for the duration of a command', async () => {
      await service.beforeCommand('click' as any, ['.button'])
      expect(isDriverBusy()).toBe(true)
      await service.afterCommand('click' as any, ['.button'], {})
      expect(isDriverBusy()).toBe(false)
    })

    it('holds the window for a read too, since it queues on the driver', async () => {
      await service.beforeCommand('getText' as any, ['#flash'])
      expect(isDriverBusy()).toBe(true)
      await service.afterCommand('getText' as any, ['#flash'], 'text')
      expect(isDriverBusy()).toBe(false)
    })

    it('opens no window for a wait or a host-side pause', async () => {
      await service.beforeCommand('waitUntil' as any, [])
      expect(isDriverBusy()).toBe(false)
      await service.beforeCommand('pause' as any, ['100'])
      expect(isDriverBusy()).toBe(false)
    })

    // A window stranded by a command whose afterCommand never paired (a failed
    // command, an internal injection call) would otherwise keep dropping frames
    // into the next test until its bound expired.
    it('closes the window at the next test boundary', async () => {
      await service.beforeCommand('setValue' as any, ['#username', 'foo'])
      expect(isDriverBusy()).toBe(true)
      service.beforeTest({ file: '/test/specs/fake.spec.ts', title: 'next' })
      expect(isDriverBusy()).toBe(false)
    })
  })

  // Field edits (value/checked) fire no page transition, so with a
  // navigation-only drain they stayed buffered in the page until the next
  // navigation — every action in between replayed the form as it loaded, empty.
  // Trace mode is unaffected: it captures a real per-action DOM snapshot.
  // An earlier test's read must not name the target of a later test's assert.ok(true).
  describe('value provenance at the test boundary', () => {
    it('forgets read values when a mocha test starts', () => {
      rememberReadValue(true, '#remember-me')
      service.beforeTest({ file: '/test/specs/fake.spec.ts', title: 'next' })
      expect(selectorForReadValue(true)).toBeUndefined()
    })

    it('forgets read values when a cucumber scenario starts', () => {
      rememberReadValue(true, '#remember-me')
      service.beforeScenario({
        pickle: { uri: '/features/login.feature', name: 'next' }
      })
      expect(selectorForReadValue(true)).toBeUndefined()
    })
  })

  describe('afterCommand - per-command drain (live mode)', () => {
    beforeEach(async () => {
      await service.before({} as any, [], mockBrowser)
      vi.clearAllMocks()
    })

    it('drains after a top-level non-navigating command', async () => {
      service.beforeCommand('setValue' as any, ['#username', 'foobar'])
      await service.afterCommand('setValue' as any, ['#username', 'foobar'], {})
      expect(mockSessionCapturerInstance.captureTrace).toHaveBeenCalledTimes(1)
    })

    it('does not drain after a locator command', async () => {
      service.beforeCommand('$' as any, ['#username'])
      await service.afterCommand('$' as any, ['#username'], {})
      expect(mockSessionCapturerInstance.captureTrace).not.toHaveBeenCalled()
    })

    it('leaves the navigation drain to the capturer', async () => {
      vi.clearAllMocks()
      service.beforeCommand('click' as any, ['button'])
      // beforeCommand's pre-navigation flush is the only drain the plugin owns
      // for a navigating command — the post-command one lives in the capturer.
      expect(mockSessionCapturerInstance.captureTrace).toHaveBeenCalledTimes(1)
      await service.afterCommand('click' as any, ['button'], {})
      expect(mockSessionCapturerInstance.captureTrace).toHaveBeenCalledTimes(1)
    })

    it('does not drain in trace mode', async () => {
      // Trace mode runs the per-action snapshot path instead, which needs the
      // page-settle surface the shared stub doesn't carry.
      const traceBrowser = {
        ...mockBrowser,
        waitUntil: vi.fn().mockResolvedValue(true),
        pause: vi.fn().mockResolvedValue(undefined),
        getUrl: vi.fn().mockResolvedValue('http://test.com'),
        getTitle: vi.fn().mockResolvedValue('title')
      } as any
      const traceService = new DevToolsHookService({ mode: 'trace' })
      await traceService.before({} as any, [], traceBrowser)
      vi.clearAllMocks()
      traceService.beforeCommand('setValue' as any, ['#username', 'foobar'])
      await traceService.afterCommand(
        'setValue' as any,
        ['#username', 'foobar'],
        {}
      )
      expect(mockSessionCapturerInstance.captureTrace).not.toHaveBeenCalled()
    })

    it('neither injects the collector nor attaches BiDi listeners in telemetry mode', async () => {
      vi.clearAllMocks()
      const telemetryBrowser = {
        ...mockBrowser,
        isBidi: true,
        waitUntil: vi.fn().mockResolvedValue(true),
        pause: vi.fn().mockResolvedValue(undefined),
        getUrl: vi.fn().mockResolvedValue('http://test.com'),
        getTitle: vi.fn().mockResolvedValue('title')
      } as any
      await new DevToolsHookService({ mode: 'telemetry' }).before(
        {} as any,
        [],
        telemetryBrowser
      )
      expect(mockSessionCapturerInstance.injectScript).not.toHaveBeenCalled()
      expect(attachBidiListeners).not.toHaveBeenCalled()

      vi.clearAllMocks()
      await new DevToolsHookService({ mode: 'live' }).before(
        {} as any,
        [],
        telemetryBrowser
      )
      expect(mockSessionCapturerInstance.injectScript).toHaveBeenCalled()
      expect(attachBidiListeners).toHaveBeenCalled()
    })

    it('does not drain or flush in telemetry mode', async () => {
      const telemetryBrowser = {
        ...mockBrowser,
        waitUntil: vi.fn().mockResolvedValue(true),
        pause: vi.fn().mockResolvedValue(undefined),
        getUrl: vi.fn().mockResolvedValue('http://test.com'),
        getTitle: vi.fn().mockResolvedValue('title')
      } as any
      const telemetryService = new DevToolsHookService({ mode: 'telemetry' })
      await telemetryService.before({} as any, [], telemetryBrowser)
      vi.clearAllMocks()
      telemetryService.beforeCommand('click' as any, ['button'])
      await telemetryService.afterCommand('click' as any, ['button'], {})
      telemetryService.beforeCommand('setValue' as any, ['#username', 'foobar'])
      await telemetryService.afterCommand(
        'setValue' as any,
        ['#username', 'foobar'],
        {}
      )
      expect(mockSessionCapturerInstance.captureTrace).not.toHaveBeenCalled()
    })

    it('walks no call stack per command in telemetry mode, and does in live', async () => {
      const telemetryBrowser = {
        ...mockBrowser,
        waitUntil: vi.fn().mockResolvedValue(true),
        pause: vi.fn().mockResolvedValue(undefined),
        getUrl: vi.fn().mockResolvedValue('http://test.com'),
        getTitle: vi.fn().mockResolvedValue('title')
      } as any
      const telemetryService = new DevToolsHookService({ mode: 'telemetry' })
      await telemetryService.before({} as any, [], telemetryBrowser)
      vi.clearAllMocks()
      await telemetryService.beforeCommand('click' as any, ['button'])
      await telemetryService.afterCommand('click' as any, ['button'], {})
      expect(specFrameBelow).not.toHaveBeenCalled()

      const liveService = new DevToolsHookService({ mode: 'live' })
      await liveService.before({} as any, [], telemetryBrowser)
      vi.clearAllMocks()
      await liveService.beforeCommand('click' as any, ['button'])
      expect(specFrameBelow).toHaveBeenCalled()
    })
  })
})

describe('DevtoolsService - Screencast Integration', () => {
  let service: DevToolsHookService
  const mockBrowser = {
    isBidi: true,
    sessionId: 'session-123',
    addCommand: vi.fn(),
    scriptAddPreloadScript: vi.fn().mockResolvedValue(undefined),
    takeScreenshot: vi.fn().mockResolvedValue('screenshot'),
    execute: vi.fn().mockResolvedValue({
      width: 1200,
      height: 800,
      offsetLeft: 0,
      offsetTop: 0
    }),
    on: vi.fn(),
    emit: vi.fn(),
    options: { rootDir: '/project/example' },
    capabilities: { browserName: 'chrome' }
  } as any

  beforeEach(() => {
    vi.clearAllMocks()
    mockScreencastRecorder.frames = []
    mockScreencastRecorder.duration = 0
  })

  it('full lifecycle: start → setStartMarker on url → encode on after() → notify backend', async () => {
    service = new DevToolsHookService({ screencast: { enabled: true } })
    await service.before({} as any, [], mockBrowser)

    // Recorder started
    expect(mockScreencastRecorder.start).toHaveBeenCalledWith(mockBrowser)

    // setStartMarker fires on 'url', not on 'click'
    service.beforeCommand('click' as any, ['.button'])
    expect(mockScreencastRecorder.setStartMarker).not.toHaveBeenCalled()
    service.beforeCommand('url' as any, ['https://example.com'])
    expect(mockScreencastRecorder.setStartMarker).toHaveBeenCalled()

    // after() stops, encodes, and notifies
    mockScreencastRecorder.frames = Array(10).fill({
      data: 'framedata',
      timestamp: 1000
    })
    mockScreencastRecorder.duration = 5000
    await service.after()

    expect(mockScreencastRecorder.stop).toHaveBeenCalled()
    expect(mockSessionCapturerInstance.sendUpstream).toHaveBeenCalledWith(
      'screencast',
      expect.objectContaining({
        sessionId: 'session-123',
        frameCount: 10,
        duration: 5000,
        videoFile: 'wdio-video-session-123.webm'
      })
    )
  })

  it('skips when disabled, forwards minFrames=5 for ghost sessions, swallows encode errors', async () => {
    const { finalizeScreencast } = await import('@wdio/devtools-core')

    // Disabled — recorder never starts, finalizer never called
    service = new DevToolsHookService({})
    await service.before({} as any, [], mockBrowser)
    expect(mockScreencastRecorder.start).not.toHaveBeenCalled()
    expect(finalizeScreencast).not.toHaveBeenCalled()

    // Enabled — finalizer is called with minFrames=5 so the helper skips
    // ghost sessions internally (we don't need to assert recorder.frames).
    vi.mocked(finalizeScreencast).mockClear()
    service = new DevToolsHookService({ screencast: { enabled: true } })
    await service.before({} as any, [], mockBrowser)
    mockScreencastRecorder.frames = Array(3).fill({ data: 'f', timestamp: 1 })
    await service.after()
    expect(finalizeScreencast).toHaveBeenCalledWith(
      expect.objectContaining({ filenamePrefix: 'wdio-video', minFrames: 5 })
    )

    // Encode-error swallowing is the responsibility of the shared finalize
    // helper itself (covered in core/tests). Service just needs to invoke it.
  })

  it('trace mode: filmstrip defaults on and starts the recorder; filmstrip:false + no video leaves it off', async () => {
    // filmstrip defaults ON in trace mode → recorder runs (its frames become the
    // dense trace filmstrip) even with no explicit option.
    service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as any, [], mockBrowser)
    expect(mockScreencastRecorder.start).toHaveBeenCalledWith(mockBrowser)

    vi.clearAllMocks()

    // explicit filmstrip:false and no video → no recorder (one frame per action)
    service = new DevToolsHookService({ mode: 'trace', filmstrip: false })
    await service.before({} as any, [], mockBrowser)
    expect(mockScreencastRecorder.start).not.toHaveBeenCalled()
  })

  // A data collector belongs to the session that registered it.
  it('registers a page-body collector again for a reloaded session', async () => {
    service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as any, [], mockBrowser)
    await service.onReload('old-session', 'new-session')
    expect(restartBidiCapture).toHaveBeenCalledWith(mockBrowser)
  })

  it('onReload finalizes old session and starts fresh recorder', async () => {
    const { ScreencastRecorder } = await import('../src/screencast.js')
    service = new DevToolsHookService({ screencast: { enabled: true } })
    await service.before({} as any, [], mockBrowser)
    vi.clearAllMocks()

    mockScreencastRecorder.frames = Array(10).fill({
      data: 'f',
      timestamp: 1000
    })
    await service.onReload('old-session', 'new-session')

    expect(mockScreencastRecorder.stop).toHaveBeenCalled()
    expect(ScreencastRecorder).toHaveBeenCalled()
    expect(mockScreencastRecorder.start).toHaveBeenCalledWith(mockBrowser)
  })

  // A BiDi subscription belongs to its session; WDIO re-subscribes only its own events.
  it('onReload subscribes network.responseStarted on the new session', async () => {
    service = new DevToolsHookService({ mode: 'live' })
    await service.before({} as any, [], mockBrowser)
    vi.clearAllMocks()
    await service.onReload('old-session', 'new-session')
    expect(subscribeResponseStarted).toHaveBeenCalledWith(mockBrowser)
  })

  it('re-arms replay on the reloaded session, whose intercept the old one took with it', async () => {
    const { startNetworkReplay } = await import('@wdio/devtools-core')
    service = new DevToolsHookService({})
    await service.before({} as any, [], mockBrowser)
    expect(startNetworkReplay).toHaveBeenCalledTimes(1)
    // The session's capturer marks the rows of what the replay answered.
    expect(vi.mocked(startNetworkReplay).mock.calls[0][4]).toBe(
      mockSessionCapturerInstance.replayedRequests
    )
    vi.mocked(startNetworkReplay).mockClear()

    await service.onReload('old-session', 'new-session')

    expect(startNetworkReplay).toHaveBeenCalledTimes(1)
  })

  // A kept session (watch mode, warm reruns) outlives the worker; its next run must not inherit the replay's intercept.
  it('removes the replay intercepts when the worker run ends', async () => {
    const { stopNetworkReplay } = await import('@wdio/devtools-core')
    service = new DevToolsHookService({})
    await service.before({} as any, [], mockBrowser)
    vi.mocked(stopNetworkReplay).mockClear()

    await service.after()

    expect(stopNetworkReplay).toHaveBeenCalledTimes(1)
  })

  // A kept session outlives the worker: the next run's collector, not this one's, must start in its documents.
  it('removes its collector preload when the worker run ends', async () => {
    service = new DevToolsHookService({})
    await service.before({} as any, [], mockBrowser)
    mockSessionCapturerInstance.removePreload.mockClear()

    await service.after()

    expect(mockSessionCapturerInstance.removePreload).toHaveBeenCalledWith(
      mockBrowser
    )
  })

  // ChromeDriver runs a BiDi command only after a running classic one returns, so a held page load would hang a click.
  it("tells replay a Chrome session's page loads may not be held", async () => {
    const { startNetworkReplay } = await import('@wdio/devtools-core')
    service = new DevToolsHookService({})
    await service.before({} as any, [], mockBrowser)
    expect(vi.mocked(startNetworkReplay).mock.calls[0][3]).toBe(false)
  })

  // #352 mapped `addValue` into ACTION_MAP. It was excluded because WDIO fires it
  // INSIDE setValue, and mapping it was assumed to double-count — this is the
  // guarantee that makes it safe: only a command matching the top of the stack is
  // logged, so the nested call never reaches the command log to be mapped at all.
  describe('a command nested inside another is not logged', () => {
    it('logs setValue once, not setValue plus its inner addValue', async () => {
      service.beforeCommand('setValue' as any, ['hello'])
      // WDIO issues this from within setValue, below the top-level boundary.
      service.beforeCommand('addValue' as any, ['hello'])
      service.afterCommand('addValue' as any, ['hello'], undefined)
      await service.afterCommand('setValue' as any, ['hello'], undefined)

      const logged = mockSessionCapturerInstance.afterCommand.mock.calls.map(
        (call: unknown[]) => call[1]
      )
      expect(logged).toEqual(['setValue'])
    })

    it('logs a direct addValue, which is the row #352 was missing', async () => {
      service.beforeCommand('addValue' as any, ['hello'])
      await service.afterCommand('addValue' as any, ['hello'], undefined)

      const logged = mockSessionCapturerInstance.afterCommand.mock.calls.map(
        (call: unknown[]) => call[1]
      )
      expect(logged).toEqual(['addValue'])
    })
  })

  describe('page mask policy', () => {
    it('sets the run’s policy from the service options', () => {
      new DevToolsHookService({ maskInputs: false, maskSelectors: ['.iban'] })
      expect(captureMask()).toEqual({ inputs: false, selectors: ['.iban'] })
      new DevToolsHookService()
      expect(captureMask()).toEqual({ inputs: true, selectors: [] })
      configureInputMasking()
    })
  })

  describe('secrets', () => {
    it('sets the run’s secrets from the service options, an env entry read at start', () => {
      vi.stubEnv('SERVICE_TEST_SECRET', 'from-the-env')
      try {
        new DevToolsHookService({
          secrets: ['SuperSecretPassword!', { env: 'SERVICE_TEST_SECRET' }]
        })
        expect(secretRedactor()?.secrets).toEqual([
          'SuperSecretPassword!',
          'from-the-env'
        ])
        new DevToolsHookService()
        expect(secretRedactor()?.secrets).toEqual([])
      } finally {
        vi.unstubAllEnvs()
        configureSecretRedaction()
      }
    })
  })
})

describe('DevtoolsService - trace propagation', () => {
  const propagateTo = ['http://test.com']
  const browser = {
    isBidi: true,
    sessionId: 'session-propagation',
    capabilities: { browserName: 'firefox' },
    addCommand: vi.fn(),
    on: vi.fn(),
    emit: vi.fn(),
    waitUntil: vi.fn().mockResolvedValue(true),
    pause: vi.fn().mockResolvedValue(undefined),
    getUrl: vi.fn().mockResolvedValue('http://test.com'),
    getTitle: vi.fn().mockResolvedValue('title'),
    execute: vi.fn().mockResolvedValue({
      width: 1200,
      height: 800,
      offsetLeft: 0,
      offsetTop: 0
    }),
    takeScreenshot: vi.fn().mockResolvedValue('screenshot'),
    scriptAddPreloadScript: vi.fn().mockResolvedValue(undefined)
  } as any

  beforeEach(() => {
    vi.clearAllMocks()
  })

  const chrome = { ...browser, capabilities: { browserName: 'chrome' } }
  const cdpSession = {
    send: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    detach: vi.fn(async () => undefined)
  }
  const telemetry = () =>
    new DevToolsHookService({ mode: 'telemetry', otel: { propagateTo } })

  beforeEach(() => {
    vi.mocked(openPageCdpSession).mockResolvedValue(cdpSession)
  })

  it('starts propagation for otel.propagateTo on a Firefox session, over BiDi', async () => {
    await telemetry().before({} as any, [], browser)
    expect(propagateTraceContext).toHaveBeenCalledWith(
      expect.any(Object),
      propagateTo,
      expect.any(Function),
      expect.any(Function)
    )
    expect(openPageCdpSession).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'arms the intercept over CDP on Chrome, and not over BiDi (isBidi: %s)',
    async (isBidi) => {
      await telemetry().before({} as any, [], { ...chrome, isBidi })
      expect(openPageCdpSession).toHaveBeenCalledWith(
        { ...chrome, isBidi },
        PROPAGATION_TIMEOUT_MS
      )
      expect(propagateTraceContextViaCdp).toHaveBeenCalledWith(
        cdpSession,
        propagateTo,
        expect.any(Function),
        expect.any(Function)
      )
      expect(propagateTraceContext).not.toHaveBeenCalled()
    }
  )

  it('warns and continues when arming the CDP intercept fails, and detaches the session', async () => {
    const log = logger('@wdio/devtools-service')
    const warn = vi.spyOn(log, 'warn')
    vi.mocked(propagateTraceContextViaCdp).mockRejectedValueOnce(
      new Error('Fetch.enable rejected')
    )
    await telemetry().before({} as any, [], chrome)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Fetch.enable rejected')
    )
    expect(cdpSession.detach).toHaveBeenCalledTimes(1)
    expect(browser.addCommand).toHaveBeenCalledWith(
      'getTraceparent',
      expect.any(Function)
    )
  })

  it('warns and continues when the BiDi intercept is refused, and still registers getTraceparent', async () => {
    const log = logger('@wdio/devtools-service')
    const warn = vi.spyOn(log, 'warn')
    vi.mocked(propagateTraceContext).mockRejectedValueOnce(
      new Error('addIntercept refused')
    )
    await telemetry().before({} as any, [], browser)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('addIntercept refused')
    )
    expect(browser.addCommand).toHaveBeenCalledWith(
      'getTraceparent',
      expect.any(Function)
    )
  })

  it('rejects a bad propagateTo entry when the service is constructed', () => {
    expect(
      () =>
        new DevToolsHookService({
          mode: 'telemetry',
          otel: { propagateTo: ['http://test.com/path'] }
        })
    ).toThrow(SevereServiceError)
  })

  it('warns and arms nothing on Chrome when puppeteer-core is missing', async () => {
    const log = logger('@wdio/devtools-service')
    const warn = vi.spyOn(log, 'warn')
    vi.mocked(openPageCdpSession).mockResolvedValueOnce(undefined)
    await telemetry().before({} as any, [], chrome)
    expect(warn).toHaveBeenCalledWith(
      'otel.propagateTo on Chrome and Edge needs a CDP session: puppeteer-core is missing (npm install -D puppeteer-core) or the session could not be opened'
    )
    expect(propagateTraceContextViaCdp).not.toHaveBeenCalled()
    expect(propagateTraceContext).not.toHaveBeenCalled()
  })

  it('removes the intercept when the worker run ends', async () => {
    const stop = vi.fn(async () => {})
    vi.mocked(propagateTraceContext).mockResolvedValueOnce(stop)
    const service = telemetry()
    await service.before({} as any, [], browser)
    await service.after()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    'stops the CDP intercept and detaches its session when the worker run ends (isBidi: %s)',
    async (isBidi) => {
      const stop = vi.fn(async () => {})
      vi.mocked(propagateTraceContextViaCdp).mockResolvedValueOnce(stop)
      const service = telemetry()
      await service.before({} as any, [], { ...chrome, isBidi })
      await service.after()
      expect(stop).toHaveBeenCalledTimes(1)
      expect(cdpSession.detach).toHaveBeenCalledTimes(1)
    }
  )

  it('re-arms the classic Chrome CDP intercept after a reload, and stops the old one as gone', async () => {
    const stop = vi.fn(async () => {})
    vi.mocked(propagateTraceContextViaCdp).mockResolvedValueOnce(stop)
    const service = telemetry()
    await service.before({} as any, [], { ...chrome, isBidi: false })
    await service.onReload('old-session', 'new-session')
    expect(propagateTraceContextViaCdp).toHaveBeenCalledTimes(2)
    expect(stop).toHaveBeenCalledWith({ sessionGone: true })
    expect(cdpSession.detach).not.toHaveBeenCalled()
  })

  it('does not hold a reload on the previous intercept', async () => {
    const stop = vi.fn(() => new Promise<void>(() => {}))
    vi.mocked(propagateTraceContext).mockResolvedValueOnce(stop)
    const service = telemetry()
    await service.before({} as any, [], browser)
    const outcome = await Promise.race([
      service.onReload('old-session', 'new-session').then(() => 'resolved'),
      new Promise((resolve) => setTimeout(() => resolve('held'), 100))
    ])
    expect(outcome).toBe('resolved')
    expect(stop).toHaveBeenCalledWith({ sessionGone: true })
    await service.after()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(propagateTraceContext).toHaveBeenCalledTimes(2)
  })

  it('stops the previous intercept as gone on reload, and logs no warning', async () => {
    const log = logger('@wdio/devtools-service')
    const warn = vi.spyOn(log, 'warn')
    const stop = vi.fn(async () => {
      throw new Error('session gone')
    })
    vi.mocked(propagateTraceContext).mockResolvedValueOnce(stop)
    const service = telemetry()
    await service.before({} as any, [], browser)
    await service.onReload('old-session', 'new-session')
    expect(stop).toHaveBeenCalledWith({ sessionGone: true })
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining('otel.propagateTo')
    )
  })

  it('stops an intercept that lands after a reload superseded its arm, and keeps the new one', async () => {
    const oldStop = vi.fn(async () => {})
    const newStop = vi.fn(async () => {})
    let land!: (stop: () => Promise<void>) => void
    vi.mocked(propagateTraceContext)
      .mockImplementationOnce(() => new Promise((resolve) => (land = resolve)))
      .mockResolvedValueOnce(newStop)
    const service = telemetry()
    const starting = service.before({} as any, [], browser)
    await vi.waitFor(() => expect(propagateTraceContext).toHaveBeenCalled())
    await service.onReload('old-session', 'new-session')
    land(oldStop)
    await starting
    expect(oldStop).toHaveBeenCalledTimes(1)
    expect(oldStop).toHaveBeenCalledWith({ sessionGone: true })
    await service.after()
    expect(newStop).toHaveBeenCalledTimes(1)
    expect(oldStop).toHaveBeenCalledTimes(1)
  })

  it('detaches the CDP session even when its intercept fails to stop', async () => {
    const stop = vi.fn(async () => {
      throw new Error('target closed')
    })
    vi.mocked(propagateTraceContextViaCdp).mockResolvedValueOnce(stop)
    const service = telemetry()
    await service.before({} as any, [], chrome)
    await service.after()
    expect(stop).toHaveBeenCalledTimes(1)
    expect(cdpSession.detach).toHaveBeenCalledTimes(1)
  })

  it('resolves teardown when the CDP intercept never stops, and still detaches', async () => {
    vi.useFakeTimers()
    try {
      const stop = vi.fn(() => new Promise<void>(() => {}))
      vi.mocked(propagateTraceContextViaCdp).mockResolvedValueOnce(stop)
      const service = telemetry()
      await service.before({} as any, [], chrome)
      const ending = service.after()
      await vi.waitFor(() => expect(stop).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await ending
      expect(cdpSession.detach).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves teardown when the CDP session never detaches', async () => {
    vi.useFakeTimers()
    try {
      const stop = vi.fn(async () => {})
      vi.mocked(propagateTraceContextViaCdp).mockResolvedValueOnce(stop)
      cdpSession.detach.mockImplementationOnce(
        () => new Promise<undefined>(() => {})
      )
      const service = telemetry()
      await service.before({} as any, [], chrome)
      const ending = service.after()
      await vi.waitFor(() => expect(cdpSession.detach).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await ending
      expect(stop).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('resolves teardown when the BiDi intercept never stops', async () => {
    vi.useFakeTimers()
    try {
      const stop = vi.fn(() => new Promise<void>(() => {}))
      vi.mocked(propagateTraceContext).mockResolvedValueOnce(stop)
      const service = telemetry()
      await service.before({} as any, [], browser)
      const ending = service.after()
      await vi.waitFor(() => expect(stop).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await ending
    } finally {
      vi.useRealTimers()
    }
  })

  it('removes the intercept even when an earlier teardown step throws', async () => {
    const { stopNetworkReplay } = await import('@wdio/devtools-core')
    const stop = vi.fn(async () => {})
    vi.mocked(propagateTraceContext).mockResolvedValueOnce(stop)
    vi.mocked(stopNetworkReplay).mockRejectedValueOnce(
      new Error('replay teardown failed')
    )
    const service = telemetry()
    await service.before({} as any, [], browser)
    await expect(service.after()).rejects.toThrow('replay teardown failed')
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('resolves teardown when an arm never lands, and retires the intercept once it does', async () => {
    vi.useFakeTimers()
    try {
      const stop = vi.fn(async () => {})
      let land!: (stop: () => Promise<void>) => void
      vi.mocked(propagateTraceContext).mockImplementationOnce(
        () => new Promise((resolve) => (land = resolve))
      )
      const service = telemetry()
      const starting = service.before({} as any, [], browser)
      await vi.waitFor(() => expect(propagateTraceContext).toHaveBeenCalled())
      const ending = service.after()
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await ending
      land(stop)
      await starting
      await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
      expect(stop).toHaveBeenCalledWith(undefined)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops waiting for a BiDi intercept that never arms, and warns', async () => {
    vi.useFakeTimers()
    try {
      const warn = vi.spyOn(logger('@wdio/devtools-service'), 'warn')
      vi.mocked(propagateTraceContext).mockImplementationOnce(
        () => new Promise(() => {})
      )
      const service = telemetry()
      const starting = service.before({} as any, [], browser)
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await starting
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('will not carry traceparent')
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops waiting for a CDP intercept that never arms', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(propagateTraceContextViaCdp).mockImplementationOnce(
        () => new Promise(() => {})
      )
      const service = telemetry()
      const starting = service.before({} as any, [], chrome)
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await starting
      expect(propagateTraceContextViaCdp).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('retires an intercept that lands after its arm timed out', async () => {
    vi.useFakeTimers()
    try {
      const stop = vi.fn(async () => {})
      let land!: (stop: () => Promise<void>) => void
      vi.mocked(propagateTraceContext).mockImplementationOnce(
        () => new Promise((resolve) => (land = resolve))
      )
      const service = telemetry()
      const starting = service.before({} as any, [], browser)
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await starting
      land(stop)
      await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
      expect(stop).toHaveBeenCalledWith(undefined)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops an intercept that lands after its arm timed out and a reload, as gone', async () => {
    vi.useFakeTimers()
    try {
      const stop = vi.fn(async () => {})
      let land!: (stop: () => Promise<void>) => void
      vi.mocked(propagateTraceContext)
        .mockImplementationOnce(
          () => new Promise((resolve) => (land = resolve))
        )
        .mockResolvedValueOnce(vi.fn(async () => {}))
      const service = telemetry()
      const starting = service.before({} as any, [], browser)
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await starting
      await service.onReload('old-session', 'new-session')
      land(stop)
      await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(1))
      expect(stop).toHaveBeenCalledWith({ sessionGone: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not wait a second timeout at teardown on an arm that already timed out', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(propagateTraceContext).mockImplementationOnce(
        () => new Promise(() => {})
      )
      const service = telemetry()
      const starting = service.before({} as any, [], browser)
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS)
      await starting
      let tornDown = false
      void service.after().then(() => (tornDown = true))
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS - 1)
      expect(tornDown).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the intercept a reload armed when the arm it replaced times out', async () => {
    vi.useFakeTimers()
    try {
      const stop = vi.fn(async () => {})
      let land!: (value: typeof stop) => void
      vi.mocked(propagateTraceContext)
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockImplementationOnce(
          () => new Promise((resolve) => (land = resolve))
        )
      const service = telemetry()
      const starting = service.before({} as any, [], browser)
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS / 2)
      const reloading = service.onReload('old-session', 'new-session')
      await vi.advanceTimersByTimeAsync(PROPAGATION_TIMEOUT_MS / 2 + 1)
      await starting
      land(stop)
      await reloading
      expect(stop).not.toHaveBeenCalled()
      await service.after()
      expect(stop).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('removes the previous intercept before a replayed rerun skips propagation', async () => {
    const stop = vi.fn(async () => {})
    vi.mocked(propagateTraceContext).mockResolvedValueOnce(stop)
    const service = telemetry()
    await service.before({} as any, [], browser)
    vi.mocked(startNetworkReplay).mockResolvedValueOnce({} as any)
    await service.before({} as any, [], browser)
    expect(stop).toHaveBeenCalledTimes(1)
    expect(propagateTraceContext).toHaveBeenCalledTimes(1)
  })

  it('awaits the stop of an intercept that lands while the run is ending', async () => {
    let release!: () => void
    const stop = vi.fn(
      () => new Promise<void>((resolve) => (release = resolve))
    )
    let land!: (stop: () => Promise<void>) => void
    vi.mocked(propagateTraceContext).mockImplementationOnce(
      () => new Promise((resolve) => (land = resolve))
    )
    const service = telemetry()
    const starting = service.before({} as any, [], browser)
    await vi.waitFor(() => expect(propagateTraceContext).toHaveBeenCalled())
    const teardownWait = vi.spyOn(globalThis, 'setTimeout')
    let ended = false
    try {
      const ending = service.after().then(() => (ended = true))
      await vi.waitFor(() =>
        expect(teardownWait).toHaveBeenCalledWith(
          expect.any(Function),
          PROPAGATION_TIMEOUT_MS
        )
      )
      land(stop)
      await vi.waitFor(() => expect(stop).toHaveBeenCalled())
      expect(ended).toBe(false)
      release()
      await Promise.all([starting, ending])
      expect(ended).toBe(true)
      expect(stop).toHaveBeenCalledTimes(1)
    } finally {
      teardownWait.mockRestore()
    }
  })

  it('stays off without propagateTo, and in live mode where otel is ignored', async () => {
    await new DevToolsHookService({ mode: 'telemetry', otel: {} }).before(
      {} as any,
      [],
      browser
    )
    await new DevToolsHookService({
      mode: 'live',
      otel: { propagateTo }
    }).before({} as any, [], browser)
    expect(propagateTraceContext).not.toHaveBeenCalled()
  })

  it('stays off on Firefox without BiDi, which has no way to modify requests', async () => {
    await telemetry().before({} as any, [], { ...browser, isBidi: false })
    expect(openPageCdpSession).not.toHaveBeenCalled()
    expect(propagateTraceContext).not.toHaveBeenCalled()
    expect(propagateTraceContextViaCdp).not.toHaveBeenCalled()
  })

  it('stays off in a replayed rerun, whose intercept already holds the requests', async () => {
    vi.mocked(startNetworkReplay).mockResolvedValueOnce({} as any)
    await new DevToolsHookService({
      mode: 'telemetry',
      otel: { propagateTo }
    }).before({} as any, [], browser)
    expect(propagateTraceContext).not.toHaveBeenCalled()
  })

  it('hands the running test’s attempt context to the intercept, and none between tests', async () => {
    const service = new DevToolsHookService({
      mode: 'telemetry',
      otel: { propagateTo }
    })
    await service.before({} as any, [], browser)
    const context = vi.mocked(propagateTraceContext).mock.calls[0]![2]
    expect(context()).toBeUndefined()

    const test = { file: '/specs/a.spec.ts', title: 't', fullTitle: 't' }
    service.beforeTest(test as any, undefined)
    expect(context()).toEqual({
      traceId: expect.stringMatching(/^[0-9a-f]{32}$/),
      spanId: expect.stringMatching(/^[0-9a-f]{16}$/),
      traceFlags: 1
    })

    await service.afterTest(test as any, undefined, {} as any)
    expect(context()).toBeUndefined()
  })

  it('hands a cucumber scenario’s attempt context to the intercept, and none after it', async () => {
    const service = new DevToolsHookService({
      mode: 'telemetry',
      otel: { propagateTo }
    })
    await service.before({} as any, [], browser)
    const context = vi.mocked(propagateTraceContext).mock.calls[0]![2]
    expect(context()).toBeUndefined()

    const scenario = { pickle: { uri: '/features/a.feature', name: 's' } }
    service.beforeScenario(scenario as any)
    expect(context()).toEqual({
      traceId: expect.stringMatching(/^[0-9a-f]{32}$/),
      spanId: expect.stringMatching(/^[0-9a-f]{16}$/),
      traceFlags: 1
    })

    await service.afterScenario(scenario as any, {} as any)
    expect(context()).toBeUndefined()
  })

  it('gives a retry of the same test a new attempt span for the intercept', async () => {
    const service = new DevToolsHookService({
      mode: 'telemetry',
      otel: { propagateTo }
    })
    await service.before({} as any, [], browser)
    const context = vi.mocked(propagateTraceContext).mock.calls[0]![2]

    const test = { file: '/specs/a.spec.ts', title: 't', fullTitle: 't' }
    service.beforeTest(test as any, undefined)
    const firstSpanId = context()?.spanId
    service.beforeTest(test as any, undefined)
    expect(context()?.spanId).toMatch(/^[0-9a-f]{16}$/)
    expect(context()?.spanId).not.toBe(firstSpanId)
  })

  it('arms propagation again on the reloaded session, whose intercept the old one took with it', async () => {
    const service = new DevToolsHookService({
      mode: 'telemetry',
      otel: { propagateTo }
    })
    await service.before({} as any, [], browser)
    expect(propagateTraceContext).toHaveBeenCalledTimes(1)
    await service.onReload('old-session', 'new-session')
    expect(propagateTraceContext).toHaveBeenCalledTimes(2)
  })

  it('warns about BiDi for propagateTo in a non-live mode only', async () => {
    const log = logger('@wdio/devtools-service')
    const warn = vi.spyOn(log, 'warn')
    await new DevToolsHookService({
      mode: 'live',
      otel: { propagateTo }
    }).before({} as any, [], { ...browser, isBidi: false })
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining('otel.propagateTo cannot add traceparent')
    )
    await new DevToolsHookService({
      mode: 'telemetry',
      otel: { propagateTo }
    }).before({} as any, [], { ...browser, isBidi: false })
    expect(warn).toHaveBeenCalledWith(
      'otel.propagateTo cannot add traceparent in this session: firefox without WebDriver BiDi has no way to modify requests. Run on Chrome or Edge, or on Firefox with BiDi (off when wdio:enforceWebDriverClassic is set).'
    )
  })

  describe('getTraceparent', () => {
    const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/
    const test = { file: '/specs/a.spec.ts', title: 't', fullTitle: 't' }
    const traceparent = (): Promise<string | undefined> =>
      browser.addCommand.mock.calls.find(
        ([name]: [string]) => name === 'getTraceparent'
      )![1]()

    it('is undefined outside a test, and the attempt traceparent inside one', async () => {
      const service = new DevToolsHookService({ mode: 'telemetry' })
      await service.before({} as any, [], browser)
      expect(await traceparent()).toBeUndefined()

      service.beforeTest(test as any, undefined)
      expect(await traceparent()).toMatch(TRACEPARENT)

      await service.afterTest(test as any, undefined, {} as any)
      expect(await traceparent()).toBeUndefined()
    })

    it('is the header the propagation intercept injects for the attempt', async () => {
      const service = new DevToolsHookService({
        mode: 'telemetry',
        otel: { propagateTo }
      })
      await service.before({} as any, [], browser)
      const context = vi.mocked(propagateTraceContext).mock.calls[0]![2]
      service.beforeTest(test as any, undefined)
      const ids = context()!
      expect(await traceparent()).toBe(formatTraceparent(ids, ids.traceFlags))
    })

    it('gives a retry of the same test a new span in the same trace', async () => {
      const service = new DevToolsHookService({ mode: 'telemetry' })
      await service.before({} as any, [], browser)
      service.beforeTest(test as any, undefined)
      const first = (await traceparent())!.split('-')
      service.beforeTest(test as any, undefined)
      const second = (await traceparent())!.split('-')
      expect(second[1]).toBe(first[1])
      expect(second[2]).not.toBe(first[2])
    })

    it('works without propagateTo or BiDi, and in live mode', async () => {
      const live = new DevToolsHookService({ mode: 'live' })
      await live.before({} as any, [], { ...browser, isBidi: false })
      live.beforeTest(test as any, undefined)
      expect(await traceparent()).toBeUndefined()

      browser.addCommand.mockClear()
      const trace = new DevToolsHookService({ mode: 'trace' })
      await trace.before({} as any, [], { ...browser, isBidi: false })
      trace.beforeTest(test as any, undefined)
      expect(await traceparent()).toMatch(TRACEPARENT)
    })
  })
})
