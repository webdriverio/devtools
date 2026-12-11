import logger from '@wdio/logger'
import {
  errorMessage,
  restoreBrowserFocus,
  startNetworkReplay
} from '@wdio/devtools-core'
import {
  observesPage,
  replaysPageLoads,
  startsBackend,
  type StrictReplayReport
} from '@wdio/devtools-shared'
import { SevereServiceError } from 'webdriverio'
import type { Capabilities } from '@wdio/types'
import type { GetSnapshotOptions, GetSnapshotResult } from '@wdio/elements'

import { SessionCapturer } from './session.js'
import type { SessionCapturerOptions } from '@wdio/devtools-core'
import { attachBidiListeners } from './bidi-listeners.js'
import { wdioInterceptTransport } from './network-replay.js'
import { runAsServiceWork } from './command-stack.js'
import { prepareOrderedSession } from './ordered-replay.js'
import { getBrowserObject } from './utils.js'
import { dashboardAddress } from './dashboard-address.js'
import { resolveSessionMetadata } from './session-metadata.js'
import type { ServiceOptions, TraceType } from './types.js'

const log = logger('@wdio/devtools-service')

export function createSessionCapturer(
  caps: Capabilities.RequestedStandaloneCapabilities,
  options: ServiceOptions,
  link: Pick<SessionCapturerOptions, 'sessionId' | 'upstream'> = {}
): SessionCapturer {
  const wdioCaps = caps as Capabilities.RequestedStandaloneCapabilities & {
    'wdio:devtoolsOptions'?: ServiceOptions
  }
  return new SessionCapturer({
    ...dashboardAddress(wdioCaps['wdio:devtoolsOptions']),
    captureOutput: observesPage(options.mode),
    ...link
  })
}

// The dashboard window took the front; Safari clicks reach nothing there.
export function restoreDashboardFocus(
  browser: WebdriverIO.Browser,
  mode: ServiceOptions['mode']
) {
  if (!startsBackend(mode)) {
    return
  }
  const browserCaps = browser.capabilities as
    { browserName?: string; platformName?: string } | undefined
  restoreBrowserFocus({
    browserName: browserCaps?.browserName,
    platformName: browserCaps?.platformName,
    host: (browser.options as { hostname?: string } | undefined)?.hostname,
    onError: (message) => log.warn(message)
  })
}

/** Resolve what the session can state about itself and both store and publish
 *  it. Stored, because the exporter serializes the capturer's own metadata:
 *  `sendUpstream` alone reached a live dashboard and was dropped before the
 *  zip, which is why a native capture claimed a 1280x720 viewport it never
 *  measured. */
export async function captureSessionMetadata(
  capturer: SessionCapturer,
  browser: WebdriverIO.Browser,
  captureType: TraceType,
  mode: ServiceOptions['mode']
): Promise<void> {
  try {
    capturer.mergeMetadata(
      await resolveSessionMetadata(browser, captureType, observesPage(mode))
    )
  } catch (err) {
    log.warn(`Could not capture session metadata: ${errorMessage(err)}`)
  }
}

// The listeners add no protocol traffic (WDIO subscribed already); a replayed rerun also adds its intercept.
export async function attachBidi(
  browser: WebdriverIO.Browser,
  capturer: SessionCapturer,
  mode: ServiceOptions['mode']
) {
  if (!browser.isBidi) {
    return
  }
  if (observesPage(mode)) {
    await attachBidiListeners(browser, capturer)
  }
  await armReplay(browser, capturer)
}

// A reloaded session needs its own intercept; the count lives on the process's one responder.
export async function armReplay(
  browser: WebdriverIO.Browser,
  capturer: SessionCapturer
) {
  if (browser.isBidi) {
    capturer.networkReplay = await startNetworkReplay(
      async () => wdioInterceptTransport(browser),
      (level, message) => log[level](message),
      false,
      replaysPageLoads(browser.capabilities),
      capturer.replayedRequests
    )
  }
}

/**
 * Synchronous injection that blocks until complete
 */
export async function injectScriptSync(
  browser: WebdriverIO.Browser,
  capturer: SessionCapturer,
  reportStrict: (report: StrictReplayReport) => void
) {
  if (!browser.isBidi) {
    throw new SevereServiceError(
      `Can not set up devtools for session with id "${browser.sessionId}" because it doesn't support WebDriver Bidi`
    )
  }

  // Ahead of the collector's preload, whose recorder reads the replay's switch at document start.
  await runAsServiceWork(() => prepareOrderedSession(browser, reportStrict))
  await capturer.injectScript(getBrowserObject(browser))
  log.info('✓ Devtools preload script active')
}

/**
 * Runtime DOM snapshot for agent auto-healing loops. Calls into
 * @wdio/elements' getSnapshot() directly — no trace-mode overhead,
 * no screenshot round-trip, no page-settling.
 *
 * Returns { format, text, elements, refs? } — see @wdio/elements GetSnapshotResult.
 */
export function registerGetSnapshot(browser: WebdriverIO.Browser) {
  browser.addCommand(
    'getSnapshot',
    async (options?: GetSnapshotOptions): Promise<GetSnapshotResult> => {
      try {
        const { getSnapshot } = await import('@wdio/elements')
        return await getSnapshot(browser, options)
      } catch (err) {
        log.warn(`getSnapshot failed: ${errorMessage(err)}`)
        return {
          format: 'legacy',
          text: '[Snapshot unavailable]',
          elements: {}
        }
      }
    }
  )
}
