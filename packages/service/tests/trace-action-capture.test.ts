import { describe, it, expect, vi, beforeEach } from 'vitest'
import type * as DevtoolsCore from '@wdio/devtools-core'
import {
  captureActionSnapshot,
  SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS,
  upsertRichestSnapshot
} from '@wdio/devtools-core'
import DevToolsHookService from '../src/index.js'
import { isServiceWork } from '../src/command-stack.js'

const mockLog = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
  error: vi.fn()
}))
vi.mock('@wdio/logger', () => ({ default: vi.fn(() => mockLog) }))

// One user-spec frame, so `beforeCommand` reads every command as top-level.
vi.mock('stack-trace', () => ({
  parse: () => [
    {
      getFileName: () => '/test/specs/fake.spec.ts',
      getLineNumber: () => 1,
      getColumnNumber: () => 1
    }
  ]
}))

/**
 * The command has to be in the log by the time `afterCommand` returns:
 * `#lastPageChange()` reads it to stamp the NEXT action's capture, and that
 * stamp is what makes an action's result the following action's "before".
 */
const commandsLog: { command: string; timestamp: number }[] = []
let clock = 0
const capturer = {
  pageResourceStore: {
    configure: vi.fn(),
    settle: vi.fn().mockResolvedValue(undefined)
  },
  afterCommand: vi.fn(async (_browser: unknown, command: string) => {
    commandsLog.push({ command, timestamp: ++clock })
  }),
  sendUpstream: vi.fn(),
  mergeMetadata: vi.fn(),
  captureTrace: vi.fn().mockResolvedValue(undefined),
  settleBackground: vi.fn(),
  pageLoaded: vi.fn(async () => {}),
  noteResolvedSelector: vi.fn(),
  resetLastSelector: vi.fn(),
  resetRetryTracker: vi.fn(),
  captureSource: vi.fn(),
  captureAssertCommand: vi.fn(),
  failLastAction: vi.fn(),
  cleanup: vi.fn(),
  commandsLog,
  sources: new Map(),
  mutations: [],
  traceLogs: [],
  consoleLogs: [],
  networkRequests: [],
  isReportingUpstream: false,
  metadata: {},
  setBrowser: vi.fn(),
  openWait: vi.fn(() => 0),
  openCommand: vi.fn(() => 0),
  resetScriptInjection: vi.fn(),
  removePreload: vi.fn().mockResolvedValue(undefined),
  /** Set by a test to stand in for the drain having brought a document the
   *  session had not anchored before. */
  replacedDocumentInLastDrain: false
}

vi.mock('../src/session.js', () => ({
  SessionCapturer: vi.fn(function () {
    return capturer
  })
}))

vi.mock('../src/screencast.js', () => ({
  ScreencastRecorder: vi.fn(function () {
    return {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      setStartMarker: vi.fn(),
      handleReload: vi.fn().mockResolvedValue(undefined),
      frames: []
    }
  })
}))

vi.mock('@wdio/devtools-core', async (importOriginal) => {
  const actual = await importOriginal<typeof DevtoolsCore>()
  return {
    ...actual,
    captureActionSnapshot: vi.fn(actual.captureActionSnapshot),
    upsertRichestSnapshot: vi.fn(actual.upsertRichestSnapshot),
    encodeToVideo: vi.fn().mockResolvedValue(undefined)
  }
})

vi.mock('node:fs/promises', () => ({
  default: { writeFile: vi.fn().mockResolvedValue(undefined) }
}))

/** A native Appium session: no `browserName` anywhere in the capabilities, so
 *  `isNativeAppSession` is true and the capture takes the screenshot +
 *  page-source path — the one an Appium run pays for. */
const nativeBrowser = () => {
  const capabilities = { platformName: 'Android', deviceName: 'emulator-5554' }
  return {
    isBidi: false,
    isMobile: true,
    isAndroid: true,
    sessionId: 'native-session',
    capabilities,
    options: { capabilities },
    addCommand: vi.fn(),
    on: vi.fn(),
    emit: vi.fn(),
    pause: vi.fn(async () => undefined),
    execute: vi.fn(async () => []),
    takeScreenshot: vi.fn(async () => 'SHOT'),
    getPageSource: vi.fn(
      async () =>
        '<hierarchy><node class="android.widget.Button" text="Hi" clickable="true" enabled="true" resource-id="a:id/hi" bounds="[0,0][100,100]"/></hierarchy>'
    ),
    getWindowSize: vi.fn(async () => ({ width: 1080, height: 2424 }))
  } as unknown as WebdriverIO.Browser
}

/** A plain web session: a browser in the capabilities, so `isNativeAppSession`
 *  is false and the capture takes the page-script path. */
const webBrowser = () => {
  const capabilities = { browserName: 'chrome', platformName: 'linux' }
  return {
    isBidi: true,
    isMobile: false,
    sessionId: 'web-session',
    capabilities,
    options: { capabilities },
    addCommand: vi.fn(),
    on: vi.fn(),
    emit: vi.fn(),
    pause: vi.fn(async () => undefined),
    // Invokes the predicate, so the probe it runs is observable — WDIO's real
    // `waitUntil` polls it.
    waitUntil: vi.fn(async (predicate: () => Promise<boolean>) => {
      await predicate()
    }),
    execute: vi.fn(async () => []),
    takeScreenshot: vi.fn(async () => 'SHOT'),
    getUrl: vi.fn(async () => 'http://example.com/'),
    getTitle: vi.fn(async () => 'Example')
  } as unknown as WebdriverIO.Browser
}

/** The service's own wrapper funnels into core's single-object signature. */
const stampedAt = (call: number): number | undefined =>
  vi.mocked(captureActionSnapshot).mock.calls[call]?.[0]?.timestamp
const namedAt = (call: number): string | undefined =>
  vi.mocked(captureActionSnapshot).mock.calls[call]?.[0]?.command

describe('trace mode: one capture per action, taken before it', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    commandsLog.length = 0
    clock = 0
    capturer.replacedDocumentInLastDrain = false
  })

  it('captures in beforeCommand and not again after the command', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)

    vi.mocked(browser.takeScreenshot).mockClear()
    vi.mocked(browser.getPageSource!).mockClear()

    await service.beforeCommand('click' as never, [])
    expect(browser.takeScreenshot).toHaveBeenCalledTimes(1)

    await service.afterCommand('click' as never, [], undefined)
    // The state this action produced belongs to the NEXT action's capture, taken
    // once the app has settled. Capturing here instead is what makes a trace
    // blurry: the screen is still moving when the command returns.
    expect(browser.takeScreenshot).toHaveBeenCalledTimes(1)
  })

  it('costs one capture per action across a sequence', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)

    vi.mocked(browser.takeScreenshot).mockClear()
    vi.mocked(browser.getPageSource!).mockClear()
    vi.mocked(captureActionSnapshot).mockClear()

    for (const command of ['click', 'setValue', 'click']) {
      await service.beforeCommand(command as never, [])
      await service.afterCommand(command as never, [], undefined)
    }

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(3)
    expect(browser.takeScreenshot).toHaveBeenCalledTimes(3)
    expect(browser.getPageSource).toHaveBeenCalledTimes(3)
  })

  it('stamps each capture at the previous action end', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    vi.mocked(captureActionSnapshot).mockClear()

    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.beforeCommand('setValue' as never, [])
    await service.afterCommand('setValue' as never, [], undefined)

    // The first action runs against a state nothing has recorded yet, so it
    // takes the capture now (it becomes the trace's initial frame). The second
    // takes the state the first produced — the first action's result IS the
    // second action's before, which is the whole design.
    expect(stampedAt(0)).toBeGreaterThan(0)
    expect(stampedAt(1)).toBe(commandsLog[0]!.timestamp)
  })

  describe('reads and waits do not capture', () => {
    const run = async (
      service: DevToolsHookService,
      commands: string[]
    ): Promise<void> => {
      for (const command of commands) {
        await service.beforeCommand(command as never, [])
        await service.afterCommand(command as never, [], undefined)
      }
    }
    const started = async () => {
      const browser = nativeBrowser()
      const service = new DevToolsHookService({ mode: 'trace' })
      await service.before({} as never, [], browser)
      vi.mocked(captureActionSnapshot).mockClear()
      return service
    }

    it('captures only the page-changing commands of click, getText x3, click', async () => {
      const service = await started()
      await run(service, ['click', 'getText', 'getText', 'getText', 'click'])
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
      expect(namedAt(0)).toBe('click')
      expect(namedAt(1)).toBe('click')
    })

    it('stamps the capture after a wait at the preceding click end', async () => {
      const service = await started()
      await run(service, ['click', 'waitForDisplayed', 'click'])
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
      expect(stampedAt(1)).toBe(commandsLog[0]!.timestamp)
    })

    it('takes an initial capture on a leading read, then one on the click', async () => {
      const service = await started()
      await run(service, ['getText', 'click'])
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
      expect(namedAt(0)).toBe('getText')
      expect(namedAt(1)).toBe('click')
    })

    it('retries the initial capture when the first read captures no screenshot', async () => {
      const service = await started()
      vi.mocked(captureActionSnapshot)
        .mockResolvedValueOnce({ timestamp: 1, command: 'getText' })
        .mockResolvedValueOnce({
          timestamp: 2,
          command: 'getText',
          screenshot: 'AA'
        })
      await run(service, ['getText', 'getText', 'getText'])
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
    })

    it('attempts the initial capture at most twice when no screenshot lands', async () => {
      const service = await started()
      vi.mocked(captureActionSnapshot)
        .mockResolvedValueOnce({ timestamp: 1, command: 'getText' })
        .mockResolvedValueOnce({ timestamp: 2, command: 'getText' })
      await run(service, ['getText', 'getText', 'getText', 'getText'])
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
    })

    it('retries the initial capture when the first capture resolves null', async () => {
      const service = await started()
      vi.mocked(captureActionSnapshot)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          timestamp: 2,
          command: 'getText',
          screenshot: 'AA'
        })
      await run(service, ['getText', 'getText', 'getText'])
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
    })

    it('retries when a page-changing first command loses its screenshot', async () => {
      const service = await started()
      vi.mocked(captureActionSnapshot)
        .mockResolvedValueOnce({ timestamp: 1, command: 'click' })
        .mockResolvedValueOnce({
          timestamp: 2,
          command: 'getText',
          screenshot: 'AA'
        })
      await run(service, ['click', 'getText', 'getText'])
      expect(namedAt(1)).toBe('getText')
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
    })

    it('takes the initial capture again for a new test', async () => {
      const service = await started()
      service.beforeTest({ file: '/spec/a.ts', title: 'one' } as never)
      await run(service, ['getText', 'getText'])
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
      service.beforeTest({ file: '/spec/a.ts', title: 'two' } as never)
      await run(service, ['getText', 'getText'])
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
    })
  })

  it('captures the final state when the session ends', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)

    vi.mocked(captureActionSnapshot).mockClear()
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.after()

    // A standalone run has no per-test hook, so the last action's result would
    // never be taken: the next action's pre-capture is what supplies it
    // everywhere else.
    expect(stampedAt(1)).toBe(commandsLog[0]!.timestamp)
    expect(stampedAt(0)).toBeGreaterThan(0)

    // A framework run reaches this finalize twice — once per test and once from
    // `after()`. The slot is recorded by then, so the second pass must not pay
    // another screenshot and page-source round trip for it.
    await service.after()
    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(2)
  })

  it('captures the last action when the previous one ended in the same millisecond', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)

    // Two action commands completing at one logged timestamp: the last one's
    // pre-capture is stamped at the previous action's end and carries the
    // upcoming command's own name, so it fills the exact command+timestamp
    // slot the finalize is about to capture — reading the answer off the
    // recorded snapshots (by timestamp or command) mistakes it for the
    // finalize's own and the last action's result is never taken.
    const sameMs = 42
    const logAtSameMs = () =>
      vi
        .mocked(capturer.afterCommand)
        .mockImplementationOnce(async (_browser: unknown, command: string) => {
          commandsLog.push({ command, timestamp: sameMs })
        })
    logAtSameMs()
    logAtSameMs()
    for (const command of ['click', 'setValue']) {
      await service.beforeCommand(command as never, [])
      await service.afterCommand(command as never, [], undefined)
    }

    vi.mocked(captureActionSnapshot).mockClear()
    await service.after()
    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(namedAt(0)).toBe('setValue')
    expect(stampedAt(0)).toBe(sameMs)

    // `after()` re-runs the finalize for the standalone path; the slot the
    // first pass recorded keeps the second from paying for it again.
    await service.after()
    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
  })

  it('captures the no-action frame once per session', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)

    vi.mocked(captureActionSnapshot).mockClear()
    await service.after()
    await service.after()

    // A session that ran no action has no timestamp to key on, so the marker
    // carries the "already captured" answer — otherwise each finalize takes the
    // same frame again under a fresh `Date.now()`.
    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(namedAt(0)).toBe('__final__')
  })

  it('settles the driver once, only for the final capture', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)

    vi.mocked(browser.pause).mockClear()
    for (const command of ['click', 'setValue']) {
      await service.beforeCommand(command as never, [])
      await service.afterCommand(command as never, [], undefined)
    }
    // Per-action captures take the page at a moment the driver is already idle —
    // paying a settle for each of them is the cost this design removed.
    expect(browser.pause).not.toHaveBeenCalled()

    await service.after()
    // The last action has no successor, so its capture is the one that needs it.
    expect(browser.pause).toHaveBeenCalledTimes(1)
  })

  it('takes the final capture at the last action, past an internal command', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    // A read the capture gates exclude, and the last thing the test did. It is
    // mapped, so counting it would stamp the final capture at a timestamp no
    // visible row owns — and skipping it entirely would lose the click's result.
    await service.beforeCommand('getUrl' as never, [])
    await service.afterCommand('getUrl' as never, [], 'http://example.com/')

    vi.mocked(captureActionSnapshot).mockClear()
    await service.after()

    expect(namedAt(0)).toBe('click')
    expect(stampedAt(0)).toBe(commandsLog[0]!.timestamp)
  })

  // Regression (#481): the user's getTitle had no row, because the title read the
  // snapshot probes for it re-enters these same hooks with the spec on the stack.
  it("logs the user's getTitle once and never the snapshot's own title probe", async () => {
    const browser = webBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    // WDIO runs the hooks for a command the service issues from inside a hook.
    vi.mocked(browser.getTitle).mockImplementation(async () => {
      await service.beforeCommand('getTitle' as never, [])
      await service.afterCommand('getTitle' as never, [], 'probe')
      return 'probe'
    })
    vi.mocked(capturer.afterCommand).mockClear()

    await service.beforeCommand('getTitle' as never, [])
    expect(browser.getTitle).toHaveBeenCalled()
    await service.afterCommand('getTitle' as never, [], 'user')

    const logged = vi
      .mocked(capturer.afterCommand)
      .mock.calls.map((call) => [call[1], (call as unknown[])[3]])
    expect(logged).toEqual([['getTitle', 'user']])
  })

  // Regression: a counter of probes in flight stayed positive once core's probe
  // timeout gave up on a getTitle that was still running, and skipped the user's
  // own getTitle issued in that window.
  it("logs the user's getTitle while a timed-out title probe is still running", async () => {
    const browser = webBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    let releaseSlowProbe: () => void = () => {}
    const slowProbeDone = new Promise<void>((resolve) => {
      releaseSlowProbe = resolve
    })
    let probes = 0
    vi.mocked(browser.getTitle).mockImplementation(async () => {
      const slow = probes++ === 0
      await service.beforeCommand('getTitle' as never, [])
      if (slow) {
        await slowProbeDone
      }
      await service.afterCommand('getTitle' as never, [], 'probe')
      return 'probe'
    })
    vi.mocked(capturer.afterCommand).mockClear()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const click = service.beforeCommand('click' as never, [])
      await vi.advanceTimersByTimeAsync(SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS + 1)
      await click
    } finally {
      vi.useRealTimers()
    }
    await service.afterCommand('click' as never, [], undefined)

    await service.beforeCommand('getTitle' as never, [])
    await service.afterCommand('getTitle' as never, [], 'user')
    releaseSlowProbe()
    await slowProbeDone
    await new Promise((resolve) => setTimeout(resolve, 0))

    const logged = vi
      .mocked(capturer.afterCommand)
      .mock.calls.map((call) => [call[1], (call as unknown[])[3]])
    expect(logged).toEqual([
      ['click', undefined],
      ['getTitle', 'user']
    ])
  })

  describe('a cucumber scenario whose After hook replaces the session', () => {
    const pickle = {
      uri: 'features/login.feature',
      name: 'logs in',
      steps: [{ id: 'step-1' }, { id: 'step-2' }]
    }

    async function scenarioUpToItsLastStep(result: {
      passed: boolean
      error?: unknown
    }) {
      const browser = nativeBrowser()
      const service = new DevToolsHookService({ mode: 'trace' })
      await service.before({} as never, [], browser)
      service.beforeScenario({ pickle })
      clock = Date.now() + 1000
      service.beforeStep({ text: 'I fill the form' })
      await service.beforeCommand('setValue' as never, [])
      await service.afterCommand('setValue' as never, [], undefined)
      await service.afterStep({ id: 'step-1' }, pickle, { passed: true })
      service.beforeStep({ text: 'I submit it' })
      await service.beforeCommand('click' as never, [])
      await service.afterCommand('click' as never, [], undefined)
      vi.mocked(captureActionSnapshot).mockClear()
      await service.afterStep(
        { id: result.passed ? 'step-2' : 'step-1' },
        pickle,
        result
      )
      return { browser, service }
    }

    it('captures the page the scenario ended on at its last step, before the After hooks run', async () => {
      const { browser, service } = await scenarioUpToItsLastStep({
        passed: true
      })
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
      expect(namedAt(0)).toBe('click')

      // The example's After hook: browser.reloadSession() gives the browser a new, blank session.
      ;(browser as { sessionId: string }).sessionId = 'reloaded-session'
      await service.afterScenario({ pickle }, { passed: true })
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    })

    it('captures at a failed step, after which cucumber skips the rest', async () => {
      await scenarioUpToItsLastStep({
        passed: false,
        error: new Error('flash text did not match')
      })
      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
      expect(namedAt(0)).toBe('click')
    })

    it('does not capture the end of the scenario at a step before its last', async () => {
      const browser = nativeBrowser()
      const service = new DevToolsHookService({ mode: 'trace' })
      await service.before({} as never, [], browser)
      service.beforeScenario({ pickle })
      service.beforeStep({ text: 'I fill the form' })
      await service.beforeCommand('setValue' as never, [])
      await service.afterCommand('setValue' as never, [], undefined)
      vi.mocked(captureActionSnapshot).mockClear()
      await service.afterStep({ id: 'step-1' }, pickle, { passed: true })
      expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
    })
  })

  it('takes no end-of-test capture from a session a hook replaced', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const test = { file: '/spec/a.ts', title: 'submit' }
    service.beforeTest(test as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)

    // A mocha afterEach that reloads the session runs before the service's afterTest.
    ;(browser as { sessionId: string }).sessionId = 'reloaded-session'
    vi.mocked(captureActionSnapshot).mockClear()
    await service.afterTest(test as never, {} as never, {} as never)

    expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
  })

  it('captures the last action of a test that reloaded its session and carried on', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const test = { file: '/spec/a.ts', title: 'reload then submit' }
    service.beforeTest(test as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)

    ;(browser as { sessionId: string }).sessionId = 'reloaded-session'
    clock = Date.now() + 1000
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    vi.mocked(captureActionSnapshot).mockClear()
    await service.afterTest(test as never, {} as never, {} as never)

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(stampedAt(0)).toBe(commandsLog.at(-1)!.timestamp)
  })

  it('takes no capture of a click on a session a later read ran after a reload', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const test = { file: '/spec/a.ts', title: 'click, reload, read' }
    service.beforeTest(test as never)
    clock = Date.now() + 1000
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)

    ;(browser as { sessionId: string }).sessionId = 'reloaded-session'
    await service.beforeCommand('getTitle' as never, [])
    await service.afterCommand('getTitle' as never, [], undefined)
    vi.mocked(captureActionSnapshot).mockClear()
    await service.afterTest(test as never, {} as never, {} as never)

    // The capture would be of the click, whose page the reloaded session no longer holds.
    expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
  })

  it('takes no capture at worker end from a session the last test reloaded', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const test = { file: '/spec/a.ts', title: 'submit' }
    service.beforeTest(test as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)

    ;(browser as { sessionId: string }).sessionId = 'reloaded-session'
    await service.afterTest(test as never, {} as never, {} as never)
    vi.mocked(captureActionSnapshot).mockClear()
    await service.after()

    expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
  })

  it('stamps the final capture at the test last page change, past later reads', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const test = { file: '/spec/a.ts', title: 'submit' }
    service.beforeTest(test as never)
    clock = Date.now() + 1000
    for (const command of ['click', 'getText', 'getText']) {
      await service.beforeCommand(command as never, [])
      await service.afterCommand(command as never, [], undefined)
    }

    vi.mocked(captureActionSnapshot).mockClear()
    await service.afterTest(test as never, {} as never, {} as never)

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(namedAt(0)).toBe('click')
    expect(stampedAt(0)).toBe(commandsLog[0]!.timestamp)
  })

  it('stamps the final capture at the last read when the test changed no page', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)

    const second = { file: '/spec/a.ts', title: 'second' }
    service.beforeTest(second as never)
    clock = Date.now() + 1000
    for (const command of ['getText', 'getText']) {
      await service.beforeCommand(command as never, [])
      await service.afterCommand(command as never, [], undefined)
    }

    vi.mocked(captureActionSnapshot).mockClear()
    await service.afterTest(second as never, {} as never, {} as never)

    expect(namedAt(0)).toBe('getText')
    expect(stampedAt(0)).toBe(commandsLog.at(-1)!.timestamp)
  })

  it('does not merge the next test first capture into the previous test slot', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)
    await service.onReload('old-session', 'new-session')

    const lastOfFirst = commandsLog[0]!.timestamp
    vi.mocked(captureActionSnapshot).mockClear()

    await new Promise((resolve) => setTimeout(resolve, 5))
    const secondTestStart = Date.now()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    // The previous test's last action already has its own capture, taken by that
    // test's finalize. Stamping this test's initial frame at the same timestamp
    // lets the richer-screenshot merge replace it — under a reloadSession the
    // row then shows the post-reload page instead of that test's last state.
    expect(stampedAt(0)).not.toBe(lastOfFirst)
    expect(stampedAt(0)).toBeGreaterThanOrEqual(secondTestStart)
  })

  it('reuses the previous test end frame when no command ran in between', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)
    const endFrame = vi.mocked(upsertRichestSnapshot).mock.calls.at(-1)![1]
    expect(endFrame.timestamp).toBe(commandsLog[0]!.timestamp)

    vi.mocked(captureActionSnapshot).mockClear()
    vi.mocked(browser.takeScreenshot).mockClear()
    const secondTestStart = Date.now()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('setValue' as never, [])

    expect(browser.takeScreenshot).toHaveBeenCalledTimes(1)
    expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
    const reused = vi.mocked(upsertRichestSnapshot).mock.calls.at(-1)![1]
    expect(reused.command).toBe('setValue')
    expect(reused).toEqual({
      ...endFrame,
      command: 'setValue',
      timestamp: expect.any(Number)
    })
    expect(reused.timestamp).toBeGreaterThanOrEqual(secondTestStart)
  })

  it('reuses the previous test end frame across lookups and reads that cannot change the page', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)

    vi.mocked(captureActionSnapshot).mockClear()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    for (const read of ['findElement', 'getElementText']) {
      await service.beforeCommand(read as never, [])
      await service.afterCommand(read as never, [], undefined)
    }
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
  })

  it('probes the first action of a test when the verification screenshot differs from the end frame', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)

    vi.mocked(captureActionSnapshot).mockClear()
    vi.mocked(browser.takeScreenshot).mockClear()
    vi.mocked(browser.getPageSource!).mockClear()
    vi.mocked(browser.takeScreenshot).mockResolvedValueOnce('CHANGED')
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(browser.getPageSource).toHaveBeenCalledTimes(1)
    expect(browser.takeScreenshot).toHaveBeenCalledTimes(2)
    expect(
      vi.mocked(upsertRichestSnapshot).mock.calls.at(-1)![1].screenshot
    ).toBe('SHOT')
  })

  it('probes the first action of a test when the verification screenshot fails', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)

    vi.mocked(captureActionSnapshot).mockClear()
    vi.mocked(browser.getPageSource!).mockClear()
    vi.mocked(browser.takeScreenshot).mockRejectedValueOnce(
      new Error('no screen')
    )
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(browser.getPageSource).toHaveBeenCalledTimes(1)
  })

  it('probes the first action of a test when the verification screenshot hangs', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)

    vi.mocked(captureActionSnapshot).mockClear()
    vi.mocked(browser.getPageSource!).mockClear()
    vi.mocked(browser.takeScreenshot).mockReturnValueOnce(new Promise(() => {}))
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const click = service.beforeCommand('click' as never, [])
      await vi.advanceTimersByTimeAsync(SNAPSHOT_DRIVER_PROBE_TIMEOUT_MS + 1)
      await click
    } finally {
      vi.useRealTimers()
    }

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(browser.getPageSource).toHaveBeenCalledTimes(1)
  })

  it('does not reuse the end frame on a web session', async () => {
    const browser = webBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)

    vi.mocked(captureActionSnapshot).mockClear()
    vi.mocked(browser.takeScreenshot).mockClear()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(browser.takeScreenshot).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'rejects',
      (b: WebdriverIO.Browser) =>
        vi
          .mocked(b.takeScreenshot)
          .mockRejectedValueOnce(new Error('no screen'))
    ],
    [
      'returns nothing',
      (b: WebdriverIO.Browser) =>
        vi.mocked(b.takeScreenshot).mockResolvedValueOnce(null as never)
    ]
  ])(
    'stops checking the end frame for the session after a check %s',
    async (_, failCheck) => {
      const browser = nativeBrowser()
      const service = new DevToolsHookService({ mode: 'trace' })
      await service.before({} as never, [], browser)
      const endOf = async (title: string) => {
        service.beforeTest({ file: '/spec/a.ts', title } as never)
        await service.beforeCommand('click' as never, [])
        await service.afterCommand('click' as never, [], undefined)
        await service.afterTest({ title } as never, {} as never, {} as never)
      }
      await endOf('first')
      failCheck(browser)
      service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
      await service.beforeCommand('click' as never, [])
      await service.afterCommand('click' as never, [], undefined)
      await service.afterTest(
        { title: 'second' } as never,
        {} as never,
        {} as never
      )

      vi.mocked(captureActionSnapshot).mockClear()
      vi.mocked(browser.takeScreenshot).mockClear()
      service.beforeTest({ file: '/spec/a.ts', title: 'third' } as never)
      await service.beforeCommand('click' as never, [])

      expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
      expect(browser.takeScreenshot).toHaveBeenCalledTimes(1)
    }
  )

  it('keeps checking the end frame after a check that differs', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    for (const title of ['first', 'second']) {
      if (title === 'second') {
        vi.mocked(browser.takeScreenshot).mockResolvedValueOnce('CHANGED')
      }
      service.beforeTest({ file: '/spec/a.ts', title } as never)
      await service.beforeCommand('click' as never, [])
      await service.afterCommand('click' as never, [], undefined)
      await service.afterTest({ title } as never, {} as never, {} as never)
    }

    vi.mocked(captureActionSnapshot).mockClear()
    vi.mocked(browser.takeScreenshot).mockClear()
    service.beforeTest({ file: '/spec/a.ts', title: 'third' } as never)
    await service.beforeCommand('click' as never, [])

    expect(browser.takeScreenshot).toHaveBeenCalledTimes(1)
    expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
  })

  it('probes the first action of a test when a wait ran between the tests', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)
    await service.beforeCommand('waitForDisplayed' as never, [])
    await service.afterCommand('waitForDisplayed' as never, [], undefined)

    vi.mocked(captureActionSnapshot).mockClear()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
  })

  it('probes the first action of a test when an internal command ran between the tests', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)
    await service.beforeCommand('execute' as never, [])
    await service.afterCommand('execute' as never, [], undefined)

    vi.mocked(captureActionSnapshot).mockClear()
    const secondTestStart = Date.now()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(stampedAt(0)).toBeGreaterThanOrEqual(secondTestStart)
  })

  it('probes the first action of a test when the previous end frame has no screenshot', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    vi.mocked(captureActionSnapshot).mockImplementationOnce(
      async ({ command, timestamp }) =>
        ({ command, timestamp, screenshot: undefined }) as never
    )
    await service.afterTest(first as never, {} as never, {} as never)
    const endFrame = vi.mocked(upsertRichestSnapshot).mock.calls.at(-1)![1]
    expect(endFrame.screenshot).toBeUndefined()

    vi.mocked(captureActionSnapshot).mockClear()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
  })

  it('does not reuse an end frame that has a screenshot but no elements', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    vi.mocked(captureActionSnapshot).mockImplementationOnce(
      async ({ command, timestamp }) =>
        ({
          command,
          timestamp,
          screenshot: 'SHOT',
          elements: [],
          snapshotText: '[Page]'
        }) as never
    )
    await service.afterTest(first as never, {} as never, {} as never)

    vi.mocked(captureActionSnapshot).mockClear()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
  })

  it('does not count the end-of-test settle as a user command', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const serviceWorkAtPause: boolean[] = []
    vi.mocked(browser.pause).mockImplementation(async () => {
      serviceWorkAtPause.push(isServiceWork())
    })
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)

    expect(serviceWorkAtPause).toEqual([true])
  })

  it('checks the end frame again after a reload re-arms the session', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const endOf = async (title: string) => {
      service.beforeTest({ file: '/spec/a.ts', title } as never)
      await service.beforeCommand('click' as never, [])
      await service.afterCommand('click' as never, [], undefined)
      await service.afterTest({ title } as never, {} as never, {} as never)
    }
    await endOf('first')
    vi.mocked(browser.takeScreenshot).mockResolvedValueOnce(null as never)
    await endOf('second')
    await service.onReload('old-session', 'new-session')
    await endOf('third')

    vi.mocked(captureActionSnapshot).mockClear()
    vi.mocked(browser.takeScreenshot).mockClear()
    service.beforeTest({ file: '/spec/a.ts', title: 'fourth' } as never)
    await service.beforeCommand('click' as never, [])

    expect(browser.takeScreenshot).toHaveBeenCalledTimes(1)
    expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
  })

  it('warns once when the end-frame check is disabled', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const endOf = async (title: string) => {
      service.beforeTest({ file: '/spec/a.ts', title } as never)
      await service.beforeCommand('click' as never, [])
      await service.afterCommand('click' as never, [], undefined)
      await service.afterTest({ title } as never, {} as never, {} as never)
    }
    await endOf('first')
    vi.mocked(browser.takeScreenshot).mockResolvedValueOnce(null as never)
    await endOf('second')
    await endOf('third')
    await endOf('fourth')

    const disabledWarnings = mockLog.warn.mock.calls.filter(([message]) =>
      String(message).includes('end-frame check disabled')
    )
    expect(disabledWarnings).toHaveLength(1)
  })

  it('probes the first action of a test after a reload with no command in between', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { file: '/spec/a.ts', title: 'first' }
    service.beforeTest(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterTest(first as never, {} as never, {} as never)
    await service.onReload('old-session', 'new-session')

    vi.mocked(captureActionSnapshot).mockClear()
    const secondTestStart = Date.now()
    service.beforeTest({ file: '/spec/a.ts', title: 'second' } as never)
    await service.beforeCommand('click' as never, [])

    expect(vi.mocked(captureActionSnapshot)).toHaveBeenCalledTimes(1)
    expect(stampedAt(0)).toBeGreaterThanOrEqual(secondTestStart)
  })

  it('reuses the previous scenario end frame when no command ran in between', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    const first = { pickle: { uri: '/spec/a.feature', name: 'first' } }
    service.beforeScenario(first as never)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    await service.afterScenario(first as never)
    const endFrame = vi.mocked(upsertRichestSnapshot).mock.calls.at(-1)![1]

    vi.mocked(captureActionSnapshot).mockClear()
    vi.mocked(browser.takeScreenshot).mockClear()
    const secondScenarioStart = Date.now()
    service.beforeScenario({
      pickle: { uri: '/spec/a.feature', name: 'second' }
    } as never)
    await service.beforeCommand('setValue' as never, [])

    expect(browser.takeScreenshot).toHaveBeenCalledTimes(1)
    expect(vi.mocked(captureActionSnapshot)).not.toHaveBeenCalled()
    const reused = vi.mocked(upsertRichestSnapshot).mock.calls.at(-1)![1]
    expect(reused).toEqual({
      ...endFrame,
      command: 'setValue',
      timestamp: expect.any(Number)
    })
    expect(reused.timestamp).toBeGreaterThanOrEqual(secondScenarioStart)
  })

  it('still lets the paint land when the wait for a load times out', async () => {
    const browser = webBrowser()
    capturer.replacedDocumentInLastDrain = true
    vi.mocked(browser.waitUntil).mockRejectedValueOnce(new Error('timeout'))
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)

    vi.mocked(browser.pause).mockClear()
    await service.after()

    // A page slow enough to blow the timeout is still mid-paint, so it is the
    // one that most needs the pause — the wait's rejection must not skip it.
    expect(browser.pause).toHaveBeenCalledTimes(1)
  })

  it('names the final capture after the action it captures', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)

    vi.mocked(captureActionSnapshot).mockClear()
    await service.after()

    // Not `__final__`: this capture IS the last action's result, and the
    // per-test screenshot reader (`lastRenderedScreenshot`) skips that marker,
    // so naming it `__final__` made the Allure screenshot show the page from
    // BEFORE the last action — the one a failure is inspected for.
    expect(namedAt(0)).toBe('click')
  })

  it('never settles the driver', async () => {
    const browser = nativeBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)

    vi.mocked(browser.pause).mockClear()
    vi.mocked(browser.execute).mockClear()
    for (const command of ['click', 'setValue', 'getText']) {
      await service.beforeCommand(command as never, [])
      await service.afterCommand(command as never, [], undefined)
    }

    // No pause, no readyState poll, no document tag: the capture happens at a
    // moment the driver is already idle, so there is nothing to wait for.
    expect(browser.pause).not.toHaveBeenCalled()
    expect(browser.execute).not.toHaveBeenCalled()
  })

  it('waits for a document the last action navigated to, and only that', async () => {
    const browser = webBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)

    vi.mocked(browser.pause).mockClear()
    vi.mocked(browser.waitUntil).mockClear()
    vi.mocked(browser.execute).mockClear()
    await service.after()

    // No new document in the final drain: the app has been at rest since the
    // last action, so its paint already landed. Waiting here is the cost this
    // design removes from every test.
    expect(browser.waitUntil).not.toHaveBeenCalled()
    expect(browser.pause).not.toHaveBeenCalled()

    capturer.replacedDocumentInLastDrain = true
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    vi.mocked(browser.pause).mockClear()
    vi.mocked(browser.waitUntil).mockClear()
    vi.mocked(browser.execute).mockClear()
    await service.after()

    // A document the session had not seen IS loading, so readyState is the
    // right question — it describes the incoming document, not the outgoing one
    // that still reports 'complete'.
    expect(browser.waitUntil).toHaveBeenCalledTimes(1)
    const bodies = vi
      .mocked(browser.execute)
      .mock.calls.map(([fn]) => String(fn))
    expect(bodies.some((body) => body.includes('readyState'))).toBe(true)
    // The old poll also required a non-empty body, which made a legitimately
    // blank destination a guaranteed timeout rather than a settled page.
    expect(bodies.some((body) => body.includes('childElementCount'))).toBe(
      false
    )
  })

  it('waits for a navigated destination even when a resource-settle drain follows the one that saw it', async () => {
    const browser = webBrowser()
    const service = new DevToolsHookService({ mode: 'trace' })
    await service.before({} as never, [], browser)
    await service.beforeCommand('click' as never, [])
    await service.afterCommand('click' as never, [], undefined)
    capturer.captureTrace.mockImplementation(async () => {
      capturer.replacedDocumentInLastDrain = true
    })
    capturer.pageResourceStore.settle.mockImplementationOnce(
      async (drain: () => Promise<unknown>) => {
        capturer.captureTrace.mockImplementation(async () => {
          capturer.replacedDocumentInLastDrain = false
        })
        await drain()
      }
    )
    vi.mocked(browser.waitUntil).mockClear()

    await service.after()

    expect(browser.waitUntil).toHaveBeenCalledTimes(1)
    capturer.captureTrace.mockReset()
    capturer.captureTrace.mockResolvedValue(undefined)
  })
})
