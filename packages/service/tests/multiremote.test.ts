import { describe, it, expect, vi, beforeEach } from 'vitest'
import type * as DevtoolsCore from '@wdio/devtools-core'
import DevToolsHookService from '../src/index.js'
import { finalizeTraceExport } from '@wdio/devtools-core'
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
const reporterMock = vi.hoisted(() => ({
  report: undefined as ((data: unknown) => void) | undefined
}))
vi.mock('../src/reporter.js', () => ({
  TestReporter: class {
    constructor(_options: object, report: (data: unknown) => void) {
      reporterMock.report = report
    }
  }
}))
vi.mock('../src/bidi-listeners.js', () => ({
  attachBidiListeners: vi.fn(),
  subscribeResponseStarted: vi.fn(),
  restartPageBodies: vi.fn()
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
  prepareOrderedReplay: vi.fn().mockResolvedValue(undefined)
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

describe('multiremote', () => {
  const foreignBeforeCommand = vi.fn()
  const foreignAfterCommand = vi.fn()
  const foreignOnReload = vi.fn()
  const sharedBeforeCommand = [foreignBeforeCommand]
  const sharedAfterCommand = [foreignAfterCommand]
  const sharedOnReload = [foreignOnReload]
  const instance = (name: string) => ({
    sessionId: `session-${name}`,
    isBidi: false,
    capabilities: { browserName: 'chrome' },
    requestedCapabilities: { browserName: 'chrome' },
    addCommand: vi.fn(),
    on: vi.fn(),
    options: {
      beforeCommand: sharedBeforeCommand,
      afterCommand: sharedAfterCommand,
      onReload: sharedOnReload
    }
  })
  let instances: Record<string, ReturnType<typeof instance>>
  let service: DevToolsHookService

  const start = async (mode: 'live' | 'trace' = 'live') => {
    instances = { a: instance('a'), b: instance('b') }
    const browser = {
      isMultiRemote: true,
      sessionId: '',
      instances: ['a', 'b'],
      getInstance: (name: string) => instances[name]
    }
    service = new DevToolsHookService({ mode })
    vi.mocked(SessionCapturer).mockClear()
    await service.before(
      {
        a: { capabilities: { browserName: 'chrome' } },
        b: { capabilities: { browserName: 'chrome' } }
      } as never,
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

  it("keeps a's session tag across a's reload, so its bucket stays one", async () => {
    const [a, b] = capturers()
    await routed(instances.a!.options.onReload)('session-a', 'session-a2')
    expect(a!.sessionId).toBe('session-a')
    expect(a!.resetScriptInjection).toHaveBeenCalledTimes(1)
    expect(b!.sessionId).toBe('session-b')
    expect(b!.resetScriptInjection).not.toHaveBeenCalled()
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
    ).toEqual(['trace-a-session-a', 'trace-b-session-b'])
    expect(
      vi.mocked(finalizeTraceExport).mock.calls.map(([ctx]) => ctx.instanceName)
    ).toEqual(['a', 'b'])
  })
})

describe('single browser', () => {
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
