import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as DevToolsCore from '@wdio/devtools-core'
import {
  onDriverCreated,
  type SessionLifecycleCtx
} from '../src/session-lifecycle.js'
import type { SeleniumDriverLike } from '../src/types.js'

const startNetworkReplay = vi.hoisted(() =>
  vi.fn(
    async (
      _transportOf: () => Promise<unknown>,
      _log: unknown,
      _testRunning?: boolean,
      _pageLoads?: boolean,
      _replayed?: unknown
    ) => undefined as unknown
  )
)
const seleniumInterceptTransport = vi.hoisted(() =>
  vi.fn(async (driver: unknown) => ({ driver }))
)
const attachBidiHandlers = vi.hoisted(() => vi.fn(async () => true))

vi.mock('@wdio/devtools-core', async (importOriginal) => ({
  ...(await importOriginal<typeof DevToolsCore>()),
  registerCollectorPreload: vi.fn(async () => false),
  startNetworkReplay,
  seleniumInterceptTransport
}))

vi.mock('../src/bidi.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  attachBidiHandlers
}))

vi.mock('../src/helpers/driverMetadata.js', () => ({
  buildDriverMetadata: vi.fn(async () => ({
    sessionId: 'sess',
    metadata: { sessionId: 'sess', capabilities: { browserName: 'chrome' } }
  }))
}))

// A stand-in the mocked BiDi, preload and replay calls only pass along.
const driver = { id: 'd1' } as unknown as SeleniumDriverLike

// The lifecycle fields onDriverCreated reads; the rest of the context is never touched.
function makeCtx(currentTest: unknown): SessionLifecycleCtx {
  return {
    options: { hostname: 'localhost', port: 0, mode: 'trace' },
    screencastOptions: {},
    detectedRunner: 'mocha',
    interceptRequestedFor: () => false,
    testManager: { getCurrentTest: () => currentTest },
    finalized: false,
    driver: undefined,
    sessionCapturer: undefined,
    actionSnapshots: [],
    snapshotCaptures: [],
    specRanges: [],
    flushedSpecs: new Set<string>(),
    traceFlushes: [],
    artifacts: [],
    filmstripFrames: [],
    setFinalized: () => {},
    ensureBackendStarted: async () => {},
    flushPendingTestActions: () => {},
    resetRetryTracker: () => {},
    clearKeepAlive: () => {}
  } as unknown as SessionLifecycleCtx
}

let ctx: SessionLifecycleCtx | undefined

beforeEach(() => {
  startNetworkReplay.mockClear()
  seleniumInterceptTransport.mockClear()
  attachBidiHandlers.mockClear()
})

afterEach(() => {
  ctx?.sessionCapturer?.cleanup()
  ctx = undefined
})

describe('selenium network replay', () => {
  it("arms the run's replay on each driver after its BiDi attach, through that driver", async () => {
    const responder = { startTest: vi.fn() }
    startNetworkReplay.mockResolvedValueOnce(responder)
    ctx = makeCtx(undefined)
    await onDriverCreated(ctx, driver)

    expect(startNetworkReplay).toHaveBeenCalledTimes(1)
    expect(startNetworkReplay.mock.invocationCallOrder[0]).toBeGreaterThan(
      attachBidiHandlers.mock.invocationCallOrder[0]
    )
    expect(ctx.sessionCapturer?.networkReplay).toBe(responder)
    // The session's capturer marks the rows of what the replay answered.
    expect(startNetworkReplay.mock.calls[0][4]).toBeDefined()
    expect(startNetworkReplay.mock.calls[0][4]).toBe(
      ctx.sessionCapturer?.replayedRequests
    )
    await expect(startNetworkReplay.mock.calls[0][0]()).resolves.toEqual({
      driver
    })
  })

  it('counts at once for a driver a running test builds, and waits for a test otherwise', async () => {
    ctx = makeCtx(undefined)
    await onDriverCreated(ctx, driver)
    ctx.sessionCapturer?.cleanup()
    ctx = makeCtx({ title: 'builds its own driver' })
    await onDriverCreated(ctx, driver)

    expect(startNetworkReplay.mock.calls.map((call) => call[2])).toEqual([
      false,
      true
    ])
  })
})
