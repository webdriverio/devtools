import {
  BIDI_SETUP_TIMEOUT_MS,
  type CaptureCallGuard
} from './capture-call-guard.js'
import {
  attachLogInspector,
  attachNetworkInspector,
  loadSeleniumSubmodule,
  type BidiHandlerSinks,
  type BidiLogger,
  type InspectorFactory
} from './bidi.js'
import { errorMessage } from './error.js'
import { PageBodies } from './page-bodies.js'
import { pageBodyCommands, seleniumBidiSend } from './selenium-bidi.js'

/** The network inspector, then this session's page-body collector over the connection the attach opened. */
async function attachNetwork(
  driver: unknown,
  factory: InspectorFactory,
  sinks: BidiHandlerSinks,
  log: BidiLogger,
  guard: CaptureCallGuard
): Promise<boolean> {
  const pageBodies = new PageBodies()
  const attached = await guard.setup(
    (signal) =>
      attachNetworkInspector(driver, factory, sinks, log, signal, pageBodies),
    BIDI_SETUP_TIMEOUT_MS,
    false,
    'BiDi network subscription'
  )
  if (attached) {
    // After the attach: racing getBidi()'s cache opens a second websocket.
    const send = await seleniumBidiSend(driver).catch((err) => {
      log('info', `page bodies: no BiDi connection (${errorMessage(err)})`)
      return undefined
    })
    await guard.setup(
      () => pageBodies.start(send && pageBodyCommands(send), log),
      BIDI_SETUP_TIMEOUT_MS,
      false,
      'BiDi data collector'
    )
  }
  return attached
}

/**
 * Attach the selenium-webdriver BiDi LogInspector + NetworkInspector to a
 * driver and route their events into the given sinks. Returns `true` when at
 * least one inspector connected — caller can disable the equivalent
 * script-injection collectors to avoid duplicates.
 *
 * Tolerant of older / non-BiDi runtimes: if either submodule fails to load
 * or the inspector factory throws (driver session doesn't have webSocketUrl
 * capability set, etc.), the corresponding stream is silently skipped and
 * the function returns false.
 *
 * @param onLog Optional callback for adapter-side logging. Receives ('info' |
 * 'warn', message) on lifecycle events. Default: silent — adapters wire their
 * own logger when they want visibility into BiDi attach state.
 */
export async function attachBidiHandlers(
  driver: unknown,
  sinks: BidiHandlerSinks,
  onLog: ((level: 'info' | 'warn', message: string) => void) | undefined,
  guard: CaptureCallGuard
): Promise<boolean> {
  const log: BidiLogger = (level, message) => onLog?.(level, message)
  const logFactory =
    loadSeleniumSubmodule<InspectorFactory>('bidi/logInspector')
  const networkFactory = loadSeleniumSubmodule<InspectorFactory>(
    'bidi/networkInspector'
  )

  let attached = 0
  if (typeof logFactory === 'function') {
    if (
      await guard.setup(
        (signal) => attachLogInspector(driver, logFactory, sinks, log, signal),
        BIDI_SETUP_TIMEOUT_MS,
        false,
        'BiDi console subscription'
      )
    ) {
      attached++
    }
  } else {
    log('info', 'selenium-webdriver/bidi/logInspector not available — skipping')
  }
  if (typeof networkFactory === 'function') {
    if (await attachNetwork(driver, networkFactory, sinks, log, guard)) {
      attached++
    }
  } else {
    log(
      'info',
      'selenium-webdriver/bidi/networkInspector not available — skipping'
    )
  }
  return attached > 0
}
