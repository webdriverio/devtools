import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterAll,
  afterEach
} from 'vitest'
import assert from 'node:assert'
import { realpathSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type * as DevtoolsCore from '@wdio/devtools-core'
import DevToolsHookService from '../src/index.js'
import {
  captureExpect,
  clearReadValues,
  finalizeTraceExport,
  rememberReadValue,
  runningMatcherCall,
  ASSERT_PATCHED_SYMBOL,
  TRACKED_ASSERT_METHODS
} from '@wdio/devtools-core'
import { expect as jestExpect } from 'expect'
import type { TraceArtifact } from '@wdio/devtools-shared'
import { SessionCapturer } from '../src/session.js'

vi.mock('stack-trace', () => ({
  parse: () => [
    {
      getFileName: () => '/test/specs/fake.spec.ts',
      getLineNumber: () => 1,
      getColumnNumber: () => 1
    }
  ]
}))

const makeCapturer = (opts: { sessionId?: string; upstream?: unknown }) => ({
  sessionId: opts.sessionId,
  upstream: opts.upstream,
  metadata: undefined as Record<string, unknown> | undefined,
  replayedRequests: {},
  pageResourceStore: {
    configure: vi.fn(),
    settle: vi.fn().mockResolvedValue(undefined)
  },
  afterCommand: vi.fn(),
  beginAssertionSelector: vi.fn(),
  coalesceAssertionIntoLastRead: vi.fn(() => false),
  captureMatcherCommand: vi.fn(),
  captureExpectCommand: vi.fn(),
  captureAssertCommand: vi.fn(),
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
  sendReplaceCommand: vi.fn(),
  resetLastSelector: vi.fn(),
  resetRetryTracker: vi.fn(),
  captureSource: vi.fn(),
  ensureSourceLoaded: vi.fn(),
  cleanup: vi.fn(),
  commandsLog: [],
  sources: new Map(),
  mutations: [],
  consoleLogs: [],
  networkRequests: []
})
type MockCapturer = ReturnType<typeof makeCapturer>

vi.mock('../src/session.js', () => ({
  SessionCapturer: vi.fn(function (opts: object = {}) {
    return makeCapturer(opts)
  })
}))
/** The replay is process-wide and reset on read, as core's is: whichever session sends it takes every session's counts. */
const replay = vi.hoisted(() => ({
  matched: 0,
  drained: [] as string[],
  sends: [] as { sessionId?: string; matched: number; drained: string[] }[]
}))
const reporterMock = vi.hoisted(() => ({
  report: undefined as ((data: unknown) => void) | undefined,
  location: undefined as ((location: string) => void) | undefined
}))
vi.mock('../src/reporter.js', () => ({
  TestReporter: class {
    constructor(
      _options: object,
      report: (data: unknown) => void,
      location: (location: string) => void
    ) {
      reporterMock.report = report
      reporterMock.location = location
    }
  }
}))
vi.mock('../src/bidi-listeners.js', () => ({
  attachBidiListeners: vi.fn(),
  subscribeResponseStarted: vi.fn(),
  restartBidiCapture: vi.fn()
}))
vi.mock('../src/intercepted-network.js', () => ({
  InterceptedNetwork: vi.fn(function () {
    return {
      start: vi.fn().mockResolvedValue(undefined),
      forward: vi.fn().mockResolvedValue(undefined)
    }
  })
}))
vi.mock('@wdio/devtools-core', async (importOriginal) => ({
  ...(await importOriginal<typeof DevtoolsCore>()),
  restoreBrowserFocus: vi.fn(),
  finalizeTraceExport: vi.fn().mockResolvedValue(undefined),
  stopNetworkReplay: vi.fn().mockResolvedValue(undefined),
  startNetworkReplay: vi.fn().mockResolvedValue(undefined),
  prepareOrderedReplay: vi.fn().mockResolvedValue(undefined),
  drainReplayedTest: vi.fn(async (drain?: () => Promise<unknown>) => {
    await drain?.()
  }),
  sendReplayReport: vi.fn(async (capturer?: MockCapturer) => {
    replay.sends.push({
      sessionId: capturer?.sessionId,
      matched: replay.matched,
      drained: [...replay.drained]
    })
    replay.matched = 0
  })
}))

/** The capturers sessions opened with, not each recorder's placeholder. */
const capturers = () =>
  vi
    .mocked(SessionCapturer)
    .mock.calls.flatMap(([opts], i) =>
      opts && 'upstream' in opts
        ? [vi.mocked(SessionCapturer).mock.results[i]!.value as MockCapturer]
        : []
    )

/** The hook routed to the instance's recorder, after the shared ones. */
const routed = <T>(hooks: T[]): T => hooks[hooks.length - 1]!

/** WDIO's own command wrapper; `@wdio/utils` is webdriverio's dependency, not the service's, and exports ESM only. */
const wdioUtils = (): Promise<{
  wrapCommand: (
    name: string,
    fn: () => Promise<unknown>
  ) => (this: object) => Promise<unknown>
}> => {
  const webdriverio = realpathSync(
    fileURLToPath(new URL('../node_modules/webdriverio', import.meta.url))
  )
  return import(
    pathToFileURL(`${webdriverio}/../@wdio/utils/build/index.js`).href
  )
}

const ASSERT_MUT = assert as unknown as Record<string | symbol, unknown>
const assertOriginals = new Map(
  TRACKED_ASSERT_METHODS.map((method) => [method, ASSERT_MUT[method]])
)
/** node:assert is patched once per process, by the first service; the next one wires its own recorders only after this. */
const unpatchAssert = () => {
  delete ASSERT_MUT[ASSERT_PATCHED_SYMBOL]
  for (const [method, original] of assertOriginals) {
    ASSERT_MUT[method] = original
  }
}
afterAll(unpatchAssert)
/** captureSpecExpect keeps the first service's sink on the global `expect`; each test starts from the runner's own. */
const globalHost = globalThis as unknown as { expect: unknown }
const runnerExpect = globalHost.expect
afterEach(() => {
  globalHost.expect = runnerExpect
})

/** Resolves once `parties` callers have reached it, so two matchers interleave step by step. */
const barrier = (parties: number) => {
  let arrived = 0
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  return () => {
    if (++arrived === parties) {
      open()
    }
    return opened
  }
}

type CommandHook = (
  command: string,
  args: unknown[],
  result?: unknown
) => unknown
interface MatcherSteps {
  service: () => DevToolsHookService
  beforeCommand: CommandHook
  afterCommand: CommandHook
  armed: () => Promise<void>
  commanded: () => Promise<void>
}

/** An expect-webdriverio matcher's hook sequence, run inside the user matcher call the spec's wrapped `expect` opened. */
jestExpect.extend({
  async toShowText(_received: unknown, text: string, steps: MatcherSteps) {
    await steps.service().beforeAssertion({ matcherName: 'toHaveText' })
    await steps.armed()
    await steps.beforeCommand('getText', [])
    await steps.afterCommand('getText', [], text)
    await steps.commanded()
    await steps.service().afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: text,
      result: { pass: true, message: () => '' }
    } as never)
    return { pass: true, message: () => '' }
  }
})
jestExpect.extend({
  async toRunCommand(
    _received: unknown,
    service: DevToolsHookService,
    run: () => Promise<unknown>
  ) {
    await service.beforeAssertion({ matcherName: 'toHaveText' })
    await run()
    await service.afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'ok',
      result: { pass: true, message: () => '' }
    } as never)
    return { pass: true, message: () => '' }
  }
})
type RunsCommand = {
  toRunCommand(
    service: DevToolsHookService,
    run: () => Promise<unknown>
  ): Promise<void>
}
type ShowText = {
  toShowText(text: string, steps: MatcherSteps): Promise<void>
}
const specExpect = captureExpect(jestExpect, {
  record: () => {},
  isActive: () => true
})
const expectShows = (steps: MatcherSteps, text: string) =>
  (specExpect({}) as unknown as ShowText).toShowText(text, steps)

const writtenMatchers = (capturer: MockCapturer) =>
  capturer.captureMatcherCommand.mock.calls.map(
    ([row]) => (row as { args: unknown[] }).args
  )

describe('multiremote', () => {
  const foreignBeforeCommand = vi.fn()
  const foreignAfterCommand = vi.fn()
  const foreignOnReload = vi.fn()
  const sharedBeforeCommand = [foreignBeforeCommand]
  const sharedAfterCommand = [foreignAfterCommand]
  const sharedOnReload = [foreignOnReload]
  const instance = (name: string) => ({
    sessionId: `session-${name.replace(/\W/g, '_')}`,
    isBidi: false,
    capabilities: { browserName: 'chrome' },
    requestedCapabilities: { browserName: 'chrome' },
    addCommand: vi.fn(),
    takeScreenshot: vi.fn().mockResolvedValue('SHOT'),
    on: vi.fn(),
    options: {
      beforeCommand: sharedBeforeCommand,
      afterCommand: sharedAfterCommand,
      onReload: sharedOnReload
    }
  })
  let instances: Record<string, ReturnType<typeof instance>>
  let service: DevToolsHookService

  const start = async (
    mode: 'live' | 'trace' = 'live',
    names: [string, string] = ['a', 'b']
  ) => {
    instances = Object.fromEntries(names.map((name) => [name, instance(name)]))
    const browser = {
      isMultiRemote: true,
      sessionId: '',
      instances: names,
      getInstance: (name: string) => instances[name]
    }
    service = new DevToolsHookService({ mode })
    vi.mocked(SessionCapturer).mockClear()
    await service.before(
      Object.fromEntries(
        names.map((name) => [name, { capabilities: { browserName: 'chrome' } }])
      ) as never,
      [],
      browser as never
    )
  }

  beforeEach(() => start())

  it('accepts multiremote capabilities in beforeSession', () => {
    expect(() =>
      new DevToolsHookService().beforeSession(
        {} as never,
        { a: { capabilities: { browserName: 'chrome' } } } as never
      )
    ).not.toThrow()
  })

  it('records each instance on its own capturer, the second sending through the first', () => {
    const [a, b] = capturers()
    expect(capturers()).toHaveLength(2)
    expect(a!.upstream).toBeUndefined()
    expect(b!.upstream).toBe(a)
    expect(a!.sessionId).toBe('session-a')
    expect(b!.sessionId).toBe('session-b')
    expect(a!.metadata?.instanceName).toBe('a')
    expect(b!.metadata?.instanceName).toBe('b')
  })

  it('gives each instance new hook arrays and leaves the shared ones untouched', () => {
    for (const name of ['a', 'b']) {
      const { options } = instances[name]!
      expect(options.beforeCommand).not.toBe(sharedBeforeCommand)
      expect(options.afterCommand).not.toBe(sharedAfterCommand)
      expect(options.onReload).not.toBe(sharedOnReload)
    }
    expect(instances.a!.options.beforeCommand).not.toBe(
      instances.b!.options.beforeCommand
    )
    expect(sharedBeforeCommand).toEqual([foreignBeforeCommand])
    expect(sharedAfterCommand).toEqual([foreignAfterCommand])
    expect(sharedOnReload).toEqual([foreignOnReload])
  })

  it('keeps the shared hooks firing once per command on each instance', async () => {
    foreignBeforeCommand.mockClear()
    foreignAfterCommand.mockClear()
    foreignOnReload.mockClear()
    for (const name of ['a', 'b']) {
      const { options } = instances[name]!
      for (const hook of options.beforeCommand) {
        await hook('click', ['#go'])
      }
      for (const hook of options.afterCommand) {
        await hook('click', ['#go'], undefined)
      }
      for (const hook of options.onReload) {
        await hook(`session-${name}`, `session-${name}2`)
      }
    }
    expect(foreignBeforeCommand).toHaveBeenCalledTimes(2)
    expect(foreignAfterCommand).toHaveBeenCalledTimes(2)
    expect(foreignOnReload).toHaveBeenCalledTimes(2)
  })

  it("makes the service's own hooks no-ops, so a command is recorded once", async () => {
    const [a, b] = capturers()
    await service.beforeCommand('click', ['#go'])
    await service.afterCommand('click' as never, ['#go'], undefined)
    await service.onReload('session-a', 'session-a2')
    for (const capturer of [a!, b!]) {
      expect(capturer.afterCommand).not.toHaveBeenCalled()
      expect(capturer.resetScriptInjection).not.toHaveBeenCalled()
    }
  })

  it("lands a command run through a's hooks on a's capturer only", async () => {
    const [a, b] = capturers()
    const { options } = instances.a!
    await routed(options.beforeCommand)('click', ['#go'])
    await routed(options.afterCommand)('click', ['#go'], undefined)

    expect(a!.afterCommand).toHaveBeenCalledWith(
      instances.a,
      'click',
      ['#go'],
      undefined,
      undefined,
      expect.anything(),
      expect.any(Number),
      undefined,
      undefined,
      expect.anything(),
      undefined
    )
    expect(b!.afterCommand).not.toHaveBeenCalled()
  })

  it('records a matcher row only on the instance whose commands ran inside it', async () => {
    const [a, b] = capturers()
    await service.beforeAssertion({ matcherName: 'toHaveText' })
    await routed(instances.a!.options.beforeCommand)('getText', ['#flash'])
    await routed(instances.a!.options.afterCommand)('getText', ['#flash'], 'ok')
    await service.afterAssertion({
      matcherName: 'toHaveText',
      expectedValue: 'ok',
      result: { pass: true, message: () => '' }
    } as never)

    expect(a!.coalesceAssertionIntoLastRead).toHaveBeenCalledTimes(1)
    expect(a!.captureMatcherCommand).toHaveBeenCalledTimes(1)
    expect(b!.coalesceAssertionIntoLastRead).not.toHaveBeenCalled()
    expect(b!.captureMatcherCommand).not.toHaveBeenCalled()
  })

  it('keeps a matcher row that ran no instance command on the first instance', async () => {
    const [a, b] = capturers()
    await service.beforeAssertion({ matcherName: 'toHaveLength' })
    await service.afterAssertion({
      matcherName: 'toHaveLength',
      expectedValue: 2,
      result: { pass: true, message: () => '' }
    } as never)

    expect(a!.captureMatcherCommand).toHaveBeenCalledTimes(1)
    expect(b!.captureMatcherCommand).not.toHaveBeenCalled()
  })

  it('writes each of two overlapping matchers on the instance it drove', async () => {
    const [a, b] = capturers()
    const armed = barrier(2)
    const commanded = barrier(2)
    const stepsOn = (name: 'a' | 'b'): MatcherSteps => ({
      service: () => service,
      beforeCommand: routed(instances[name]!.options.beforeCommand),
      afterCommand: routed(instances[name]!.options.afterCommand),
      armed,
      commanded
    })

    await Promise.all([
      expectShows(stepsOn('a'), 'on a'),
      expectShows(stepsOn('b'), 'on b')
    ])

    expect(writtenMatchers(a!)).toEqual([['on a']])
    expect(writtenMatchers(b!)).toEqual([['on b']])
  })

  it("sees the user matcher call inside an instance's routed hooks when WDIO's wrapCommand runs them", async () => {
    const [a, b] = capturers()
    const { wrapCommand } = await wdioUtils()
    const getText = wrapCommand('getText', async () => 'ok')
    const { options } = instances.b!
    const seen: (object | undefined)[] = []
    options.beforeCommand.push(
      vi.fn(() => {
        seen.push(runningMatcherCall())
      })
    )
    let call: object | undefined

    await (specExpect({}) as unknown as RunsCommand).toRunCommand(
      service,
      () => {
        call = runningMatcherCall()
        return getText.call({ ...instances.b, options })
      }
    )

    expect(call).toBeDefined()
    expect(seen).toEqual([call])
    expect(b!.captureMatcherCommand).toHaveBeenCalledTimes(1)
    expect(a!.captureMatcherCommand).not.toHaveBeenCalled()
  })

  it('sends one replay report per test from the first instance, after both have drained', async () => {
    const [a, b] = capturers()
    for (const [capturer, matched] of [
      [a!, 2],
      [b!, 3]
    ] as const) {
      capturer.captureTrace.mockImplementation(
        async (browser: { sessionId: string }) => {
          replay.matched += matched
          replay.drained.push(browser.sessionId)
        }
      )
    }
    replay.drained = []
    replay.sends = []
    replay.matched = 0

    await service.afterTest(
      { file: '/specs/a.ts', title: 't' } as never,
      {} as never,
      {} as never
    )

    expect(replay.sends).toEqual([
      {
        sessionId: 'session-a',
        matched: 5,
        drained: ['session-a', 'session-b']
      }
    ])
  })

  it('writes a plain-value assertion on the instance that read the value', async () => {
    unpatchAssert()
    await start()
    const [a, b] = capturers()
    clearReadValues()
    rememberReadValue('Admin panel', '#title', 'session-b')
    rememberReadValue('Welcome', '#flash', 'session-a')
    rememberReadValue('Welcome', '#flash', 'session-b')
    assert.equal('Admin panel', 'Admin panel')
    assert.equal('Welcome', 'Welcome')
    assert.equal('never read', 'never read')

    const owners = (capturer: MockCapturer) =>
      capturer.captureAssertCommand.mock.calls.map(
        ([row]) => (row as { args: unknown[] }).args[0]
      )
    expect(owners(b!)).toEqual(['Admin panel'])
    expect(owners(a!)).toEqual(['Welcome', 'never read'])
  })

  it('lists only its own artifacts in each instance manifest, and announces every trace', async () => {
    await start('trace')
    const manifests: TraceArtifact[][] = []
    vi.mocked(finalizeTraceExport).mockImplementation(async (ctx) => {
      ctx.onArtifact?.({
        kind: 'trace',
        path: `${ctx.fileStem}.zip`,
        scope: 'session',
        testUids: [],
        retained: true
      })
      manifests.push([...(ctx.collectedArtifacts ?? [])])
      return []
    })
    const stdout = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true)
    try {
      await service.after()
      expect(manifests.map((list) => list.map(({ path }) => path))).toEqual([
        ['trace-a-2p-session-a.zip'],
        ['trace-b-2q-session-b.zip']
      ])
      const announced = stdout.mock.calls.map(([line]) => String(line))
      expect(announced).toContain(
        'DevTools trace saved to trace-a-2p-session-a.zip\n'
      )
      expect(announced).toContain(
        'DevTools trace saved to trace-b-2q-session-b.zip\n'
      )
    } finally {
      stdout.mockRestore()
      vi.mocked(finalizeTraceExport).mockReset().mockResolvedValue([])
    }
  })

  it("keeps a's session tag across a's reload, so its bucket stays one", async () => {
    const [a, b] = capturers()
    await routed(instances.a!.options.onReload)('session-a', 'session-a2')
    expect(a!.sessionId).toBe('session-a')
    expect(a!.resetScriptInjection).toHaveBeenCalledTimes(1)
    expect(b!.sessionId).toBe('session-b')
    expect(b!.resetScriptInjection).not.toHaveBeenCalled()
  })

  describe('a failure instance b already recorded', () => {
    const thrown = (fn: () => unknown): unknown => {
      try {
        fn()
      } catch (err) {
        return err
      }
      throw new Error('did not throw')
    }
    const failOnB = async () => {
      globalHost.expect = jestExpect
      await start()
      clearReadValues()
      rememberReadValue('abc', '#label', 'session-b')
      return thrown(() =>
        (globalThis as unknown as { expect: typeof jestExpect })
          .expect('abc')
          .toMatch(/^.{6,}$/)
      )
    }

    it('writes no second failed row on a at afterTest', async () => {
      const error = await failOnB()
      const [a, b] = capturers()
      expect(b!.captureExpectCommand).toHaveBeenCalledTimes(1)

      await service.afterTest(
        { file: '/specs/a.ts', title: 't' } as never,
        {} as never,
        { passed: false, error } as never
      )

      expect(a!.captureExpectCommand).not.toHaveBeenCalled()
      expect(a!.captureMatcherCommand).not.toHaveBeenCalled()
    })

    it('writes no second failed row on a at afterStep', async () => {
      const error = await failOnB()
      const [a, b] = capturers()
      expect(b!.captureExpectCommand).toHaveBeenCalledTimes(1)

      await service.afterStep({ id: 's1' }, { steps: [{ id: 's1' }] }, {
        passed: false,
        error
      } as never)

      expect(a!.captureExpectCommand).not.toHaveBeenCalled()
      expect(a!.captureMatcherCommand).not.toHaveBeenCalled()
    })

    it('completes the failed row on each instance that recorded the failure', async () => {
      globalHost.expect = jestExpect
      await start()
      const failOn = (name: string) => {
        clearReadValues()
        rememberReadValue('abc', '#label', `session-${name}`)
        return thrown(() =>
          (globalThis as unknown as { expect: typeof jestExpect })
            .expect('abc')
            .toMatch(/^.{6,}$/)
        )
      }
      failOn('a')
      const error = failOn('b')
      const [a, b] = capturers()

      await service.afterTest(
        { file: '/specs/a.ts', title: 't' } as never,
        {} as never,
        { passed: false, error } as never
      )

      for (const capturer of [a!, b!]) {
        expect(capturer.captureExpectCommand).toHaveBeenCalledTimes(1)
        expect(capturer.captureMatcherCommand).not.toHaveBeenCalled()
        expect(capturer.sendReplaceCommand).toHaveBeenCalledTimes(1)
      }
    })

    it("finalizes a pending matcher on every instance and completes the recorder's failed row", async () => {
      const error = await failOnB()
      await service.beforeAssertion({
        matcherName: 'toHaveText',
        expectedValue: 'Hi'
      })
      const [a, b] = capturers()

      await service.afterTest(
        { file: '/specs/a.ts', title: 't' } as never,
        {} as never,
        { passed: false, error } as never
      )

      expect(a!.captureMatcherCommand).toHaveBeenCalledTimes(1)
      expect(a!.captureExpectCommand).not.toHaveBeenCalled()
      expect(b!.sendReplaceCommand).toHaveBeenCalledTimes(1)
      expect(b!.sendReplaceCommand.mock.calls[0]![1]).toBe(
        b!.captureExpectCommand.mock.calls[0]![0]
      )
      expect(b!.captureExpectCommand).toHaveBeenCalledTimes(1)
      expect(b!.captureMatcherCommand).toHaveBeenCalledTimes(1)
    })
  })

  it('loads a source the reporter reports into every instance', () => {
    const [a, b] = capturers()
    const config = { reporters: [] as unknown[] }
    service.beforeSession(config as never, {} as never)
    const Reporter = config.reporters[0] as new (options: object) => unknown
    new Reporter({})
    reporterMock.location?.('/specs/steps.feature')
    expect(a!.ensureSourceLoaded).toHaveBeenCalledWith('/specs/steps.feature')
    expect(b!.ensureSourceLoaded).toHaveBeenCalledWith('/specs/steps.feature')
  })

  it('routes worker-level frames through the first capturer', () => {
    const [a, b] = capturers()
    const config = { reporters: [] as unknown[] }
    service.beforeSession(config as never, {} as never)
    const Reporter = config.reporters[0] as new (options: object) => unknown
    new Reporter({})
    reporterMock.report?.([])
    expect(a!.sendUpstream).toHaveBeenCalledWith('suites', [])
    expect(b!.sendUpstream).not.toHaveBeenCalledWith('suites', [])
  })

  it('names each instance in its session trace file', async () => {
    await start('trace')
    vi.mocked(finalizeTraceExport).mockClear()
    await service.after()
    expect(
      vi.mocked(finalizeTraceExport).mock.calls.map(([ctx]) => ctx.fileStem)
    ).toEqual(['trace-a-2p-session-a', 'trace-b-2q-session-b'])
    expect(
      vi.mocked(finalizeTraceExport).mock.calls.map(([ctx]) => ctx.instanceName)
    ).toEqual(['a', 'b'])
  })

  it('keeps a slashed instance name out of its session trace file stem', async () => {
    await start('trace', ['desktop/chrome', 'b'])
    vi.mocked(finalizeTraceExport).mockClear()
    await service.after()
    const [stem] = vi
      .mocked(finalizeTraceExport)
      .mock.calls.map(([ctx]) => ctx.fileStem)
    expect(stem).toMatch(
      /^trace-desktop-chrome-[a-z0-9]{1,8}-session-desktop_chrome$/
    )
  })
})

describe('single browser', () => {
  it('writes both of two overlapping matchers', async () => {
    const service = new DevToolsHookService({ mode: 'live' })
    vi.mocked(SessionCapturer).mockClear()
    await service.before({} as never, [], {
      sessionId: 'solo',
      isBidi: false,
      capabilities: {},
      addCommand: vi.fn(),
      on: vi.fn()
    } as never)
    const [capturer] = capturers()
    const armed = barrier(2)
    const commanded = barrier(2)
    const steps: MatcherSteps = {
      service: () => service,
      beforeCommand: (command, args) =>
        service.beforeCommand(command, args as string[]),
      afterCommand: (command, args, result) =>
        service.afterCommand(command as never, args, result),
      armed,
      commanded
    }

    await Promise.all([
      expectShows(steps, 'first'),
      expectShows(steps, 'second')
    ])

    expect(writtenMatchers(capturer!)).toEqual(
      expect.arrayContaining([['first'], ['second']])
    )
    expect(writtenMatchers(capturer!)).toHaveLength(2)
  })

  it('stamps no session id on its capturer, before or after a reload', async () => {
    const service = new DevToolsHookService({ mode: 'live' })
    vi.mocked(SessionCapturer).mockClear()
    await service.before({} as never, [], {
      sessionId: 'solo',
      isBidi: false,
      capabilities: {},
      addCommand: vi.fn(),
      on: vi.fn()
    } as never)
    const [capturer] = capturers()
    expect(capturer!.sessionId).toBeUndefined()
    expect(capturer!.upstream).toBeUndefined()
    expect(capturer!.metadata?.instanceName).toBeUndefined()

    await service.onReload('solo', 'solo-2')
    expect(capturer!.sessionId).toBeUndefined()
    expect(capturer!.resetScriptInjection).toHaveBeenCalledTimes(1)
  })
})
