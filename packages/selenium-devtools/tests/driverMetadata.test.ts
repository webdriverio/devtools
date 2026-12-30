import { describe, expect, it, vi, afterEach } from 'vitest'
import { buildDriverMetadata } from '../src/helpers/driverMetadata.js'
import { getDriverOriginals } from '../src/driverPatcher.js'
import { SELENIUM_RUNNER_ID } from '../src/constants.js'
import type { SeleniumDriverLike } from '../src/types.js'

/**
 * Shaped like selenium's own `Capabilities`: the data lives in a private Map
 * reachable through `keys()`/`get()`, and `serialize` exists only under a
 * Symbol. A stub with a string-keyed `serialize()` — which is what this used
 * to be — validates a shape no driver has ever had.
 */
function capabilitiesStub(bag: Record<string, unknown>) {
  const map = new Map(Object.entries(bag))
  return { keys: () => map.keys(), get: (key: string) => map.get(key) }
}

function driverStub(
  sessionId = 'sess-1',
  bag: Record<string, unknown> = { browserName: 'chrome' }
): SeleniumDriverLike {
  return {
    getSession: () => Promise.resolve({ getId: () => sessionId }),
    getCapabilities: () => Promise.resolve(capabilitiesStub(bag))
  } as unknown as SeleniumDriverLike
}

/** `getDriverOriginals` hands back the module's own object, so a test sets the
 *  unpatched methods by writing onto it — and must clear them again, since the
 *  patcher's state is module-level and outlives one test. */
function setDriverOriginalsForTest(originals: Record<string, unknown>) {
  const bag = getDriverOriginals() as Record<string, unknown>
  for (const key of Object.keys(bag)) {
    delete bag[key]
  }
  Object.assign(bag, originals)
}

afterEach(() => setDriverOriginalsForTest({}))

async function metadataFor(
  detectedRunner: string | null,
  rerunTemplate: string | undefined = 'npx mocha --grep "{{testName}}"'
) {
  const { metadata } = await buildDriverMetadata({
    driver: driverStub(),
    driverReadyTs: Date.now(),
    observePage: true,
    detectedRunner,
    rerunTemplate
  })
  return metadata as {
    runner?: string
    options?: { framework?: string; runCapabilities?: Record<string, boolean> }
  }
}

describe('buildDriverMetadata', () => {
  it('passes the settings of the run controls on', async () => {
    const { metadata } = await buildDriverMetadata({
      driver: driverStub(),
      driverReadyTs: Date.now(),
      observePage: false,
      detectedRunner: 'mocha',
      parallel: 2,
      watch: false
    })
    expect(metadata?.options).toMatchObject({ parallel: 2, watch: false })
  })

  it('names the adapter on the typed `runner` field', async () => {
    // `runner` means TestRunnerId everywhere; the mocha/jest/cucumber value is
    // `detectedRunner` and must never leak into this field.
    const metadata = await metadataFor('mocha')

    expect(metadata?.runner).toBe(SELENIUM_RUNNER_ID)
  })

  it('leaves the same fact off `options.framework`', async () => {
    // One carrier per fact: the sidebar reads `Metadata.runner` and only falls
    // back to the option for zips recorded before that field existed.
    const metadata = await metadataFor('mocha')

    expect(metadata?.options?.framework).toBeUndefined()
  })

  it('derives run capabilities from the detected JS runner, not from `runner`', async () => {
    // Cucumber's `--name` filters scenarios but not Gherkin steps, so leaf-step
    // rerun stays disabled — a per-detectedRunner distinction the adapter-wide
    // `runner` value cannot make.
    expect((await metadataFor('cucumber'))?.options?.runCapabilities).toEqual({
      canRunSuites: true,
      canRunTests: false,
      canRunAll: true
    })
    expect((await metadataFor('mocha'))?.options?.runCapabilities).toEqual({
      canRunSuites: true,
      canRunTests: true,
      canRunAll: true
    })
  })

  it('offers no rerun when no command to start one is known', async () => {
    const { metadata } = await buildDriverMetadata({
      driver: driverStub(),
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'jest'
    })
    expect(
      (metadata as { options?: { runCapabilities?: unknown } }).options
        ?.runCapabilities
    ).toEqual({ canRunSuites: false, canRunTests: false, canRunAll: false })
  })

  // Regression: without a command that picks a test, its rerun button started the whole suite.
  it('offers only a rerun of everything when just the launch command is known', async () => {
    const { metadata } = await buildDriverMetadata({
      driver: driverStub(),
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'jest',
      launchCommand: 'npm run e2e'
    })
    expect(
      (metadata as { options?: { runCapabilities?: unknown } }).options
        ?.runCapabilities
    ).toEqual({ canRunSuites: false, canRunTests: false, canRunAll: true })
  })

  it('returns no metadata when the driver cannot be queried', async () => {
    const { sessionId, metadata } = await buildDriverMetadata({
      driver: {
        getSession: () => Promise.reject(new Error('no such session'))
      } as unknown as SeleniumDriverLike,
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'mocha'
    })

    expect(sessionId).toBeUndefined()
    expect(metadata).toBeUndefined()
  })
})

/**
 * `Capabilities` keeps its data in a private Map and exposes `serialize` only
 * under a Symbol, so the instance reached the dashboard as `{"map_":{}}` — no
 * device on the trace, a guessed browser name, and an empty capabilities pane.
 */
describe('buildDriverMetadata capability serialization', () => {
  const NATIVE = {
    platformName: 'Android',
    'appium:automationName': 'UiAutomator2',
    'appium:app': '/app.apk'
  }

  it('flattens the driver capabilities into a readable bag', async () => {
    const { metadata } = await buildDriverMetadata({
      driver: driverStub('sess-1', NATIVE),
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'mocha'
    })

    expect(metadata?.capabilities).toEqual(NATIVE)
  })

  it('survives the JSON round trip that carries it upstream', async () => {
    const { metadata } = await buildDriverMetadata({
      driver: driverStub('sess-1', NATIVE),
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'mocha'
    })

    expect(
      JSON.parse(JSON.stringify({ capabilities: metadata?.capabilities }))
        .capabilities
    ).toEqual(NATIVE)
  })

  it('reads a bag that is already plain', async () => {
    const { metadata } = await buildDriverMetadata({
      driver: {
        getSession: () => Promise.resolve({ getId: () => 'sess-2' }),
        getCapabilities: () => Promise.resolve({ browserName: 'firefox' })
      } as unknown as SeleniumDriverLike,
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'mocha'
    })

    expect(metadata?.capabilities).toEqual({ browserName: 'firefox' })
  })
})

// #373: without this the exporter falls back to 1280x720 and every Selenium
// trace — desktop included — is replayed at proportions the run never had.
describe('buildDriverMetadata viewport', () => {
  it('publishes the page viewport through the unpatched executeScript', async () => {
    const executeScript = vi.fn().mockResolvedValue({
      width: 1512,
      height: 857,
      offsetLeft: 0,
      offsetTop: 0,
      scale: 1
    })
    setDriverOriginalsForTest({ executeScript })
    const { metadata } = await buildDriverMetadata({
      driver: driverStub(),
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'mocha'
    })
    expect((metadata as { viewport?: unknown }).viewport).toEqual({
      width: 1512,
      height: 857,
      offsetLeft: 0,
      offsetTop: 0,
      scale: 1
    })
  })

  it('measures the device window on a native session', async () => {
    const executeScript = vi.fn()
    const manage = vi.fn().mockReturnValue({
      window: () => ({ getRect: () => ({ width: 1080, height: 2219 }) })
    })
    setDriverOriginalsForTest({ executeScript, manage })
    const { metadata } = await buildDriverMetadata({
      driver: driverStub('sess-native', {
        platformName: 'Android',
        'appium:automationName': 'UiAutomator2'
      }),
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'mocha'
    })
    expect((metadata as { viewport?: unknown }).viewport).toEqual({
      width: 1080,
      height: 2219,
      offsetLeft: 0,
      offsetTop: 0,
      scale: 1
    })
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('omits the viewport rather than failing when the read throws', async () => {
    setDriverOriginalsForTest({
      executeScript: vi.fn().mockRejectedValue(new Error('no such window'))
    })
    const { metadata } = await buildDriverMetadata({
      driver: driverStub(),
      driverReadyTs: Date.now(),
      observePage: true,
      detectedRunner: 'mocha'
    })
    expect(metadata).toBeDefined()
    expect('viewport' in (metadata as object)).toBe(false)
  })
})

describe('buildDriverMetadata without a page to observe', () => {
  it('reads no viewport and sends no page command', async () => {
    const executeScript = vi.fn().mockResolvedValue({ width: 1, height: 1 })
    const getRect = vi.fn()
    const manage = vi.fn().mockReturnValue({ window: () => ({ getRect }) })
    setDriverOriginalsForTest({ executeScript, manage })
    const { metadata } = await buildDriverMetadata({
      driver: driverStub(),
      driverReadyTs: Date.now(),
      observePage: false,
      detectedRunner: 'mocha'
    })
    expect('viewport' in (metadata as object)).toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
    expect(manage).not.toHaveBeenCalled()
    expect(getRect).not.toHaveBeenCalled()
  })
})
