import logger from '@wdio/logger'
import {
  type BidiHandlerSinks,
  type CaptureCallGuard,
  attachBidiHandlers as attachBidiHandlersCore,
  buildBidiSinks as buildBidiSinksCore,
  errorMessage
} from '@wdio/devtools-core'
import type { SessionCapturer } from './session.js'
import { noteAlertsLeftOpen } from './unexpected-alerts.js'

const log = logger('@wdio/selenium-devtools:bidi')

// Generic BiDi attach/load helpers live in @wdio/devtools-core; re-exported
// here so existing internal imports from './bidi.js' continue to resolve.
export {
  arrayHeadersToObject,
  loadSeleniumSubmodule,
  type BidiHandlerSinks
} from '@wdio/devtools-core'

// Sets webSocketUrl=true so the driver actually exposes the BiDi channel.
// Selenium-specific because it operates on the selenium-webdriver Builder.
/** Minimal shape of a selenium-webdriver `Builder` we touch. */
interface CapabilitiesLike {
  get?: (key: string) => unknown
  set?: (key: string, value: unknown) => void
  has?: (key: string) => boolean
}
interface BuilderLike {
  getCapabilities?: () => CapabilitiesLike | null | undefined
  getChromeOptions?: () => CapabilitiesLike | undefined
  getEdgeOptions?: () => CapabilitiesLike | undefined
  getFirefoxOptions?: () => CapabilitiesLike | undefined
  getSafariOptions?: () => CapabilitiesLike | undefined
}

function asBuilder(value: unknown): BuilderLike | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  return value as BuilderLike
}

/** Whether the test chose what happens to an alert, on its capabilities or on the browser options merged into them. */
function setsPromptBehavior(builder: BuilderLike, caps: CapabilitiesLike) {
  return [
    caps,
    builder.getChromeOptions?.(),
    builder.getEdgeOptions?.(),
    builder.getFirefoxOptions?.(),
    builder.getSafariOptions?.()
  ].some((from) => from?.has?.('unhandledPromptBehavior'))
}

export function ensureBidiCapability(rawBuilder: unknown): void {
  const builder = asBuilder(rawBuilder)
  if (!builder) {
    return
  }
  try {
    const caps =
      typeof builder?.getCapabilities === 'function'
        ? builder.getCapabilities()
        : null
    if (!caps || typeof caps.set !== 'function') {
      return
    }
    if (typeof caps.has === 'function' && caps.has('webSocketUrl')) {
      return
    }
    caps.set('webSocketUrl', true)
    // On a BiDi session the browser dismisses an alert the moment it opens, unless told to leave it to the test.
    if (!setsPromptBehavior(builder, caps)) {
      caps.set('unhandledPromptBehavior', 'ignore')
      noteAlertsLeftOpen(caps)
    }
    log.info('Set webSocketUrl=true on builder capabilities (BiDi enabled)')
  } catch (err) {
    log.warn(`Failed to set webSocketUrl capability: ${errorMessage(err)}`)
  }
}

// `--headless=old` (not `=new`) — `new` produces all-black frames under
// CDP `Page.startScreencast` on macOS (upstream Chrome bug).
// Selenium-specific because it operates on the selenium-webdriver Builder.
export function ensureHeadlessChrome(rawBuilder: unknown): void {
  const builder = asBuilder(rawBuilder)
  if (!builder) {
    return
  }
  try {
    const caps =
      typeof builder?.getCapabilities === 'function'
        ? builder.getCapabilities()
        : null
    if (
      !caps ||
      typeof caps.get !== 'function' ||
      typeof caps.set !== 'function'
    ) {
      return
    }
    const existing = (caps.get('goog:chromeOptions') ?? {}) as {
      args?: unknown
      [k: string]: unknown
    }
    const args: string[] = Array.isArray(existing.args)
      ? (existing.args as string[]).slice()
      : []
    const hasHeadless = args.some(
      (a) => typeof a === 'string' && a.startsWith('--headless')
    )
    if (hasHeadless) {
      return
    }
    args.push('--headless=old')
    caps.set('goog:chromeOptions', { ...existing, args })
    log.info('Injected --headless=old into Chrome capabilities')
  } catch (err) {
    log.warn(`Failed to set headless Chrome option: ${errorMessage(err)}`)
  }
}

/**
 * Selenium-specific wrapper around the core `attachBidiHandlers`. Adds the
 * adapter's logger so users see BiDi lifecycle events under the
 * `@wdio/selenium-devtools:bidi` namespace they're used to.
 */
export async function attachBidiHandlers(
  driver: unknown,
  sinks: BidiHandlerSinks,
  guard: CaptureCallGuard
): Promise<boolean> {
  return attachBidiHandlersCore(
    driver,
    sinks,
    (level, message) => log[level](message),
    guard
  )
}

export function buildBidiSinks(capturer: SessionCapturer): BidiHandlerSinks {
  return buildBidiSinksCore(capturer, () => {
    capturer.bidiConsoleObserved = true
  })
}
