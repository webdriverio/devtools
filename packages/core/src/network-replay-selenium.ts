import {
  isOrderReplayResult,
  ORDER_REPLAY_EXPRESSION
} from '@wdio/devtools-shared'

import { blockedRequestOf, type InterceptTransport } from './network-replay.js'
import type { OrderPage } from './ordered-replay.js'
import { bidiSender, seleniumBidi, type BidiSend } from './selenium-bidi.js'

/** The replay transport over a selenium-webdriver driver's BiDi connection, or undefined when it has none. */
export async function seleniumInterceptTransport(
  driver: unknown
): Promise<InterceptTransport | undefined> {
  const bidi = await seleniumBidi(driver)
  if (!bidi) {
    return undefined
  }
  const send = bidiSender(bidi)
  return {
    async addIntercept(params) {
      await bidi.subscribe('network.beforeRequestSent')
      const { intercept } = await send('network.addIntercept', params)
      if (typeof intercept !== 'string') {
        throw new Error('network.addIntercept answered without an intercept id')
      }
      return intercept
    },
    onBlockedRequest(listener) {
      bidi.socket.on('message', (raw) => {
        let frame: { method?: string; params?: unknown }
        try {
          frame = JSON.parse(String(raw))
        } catch {
          return
        }
        const blocked =
          frame.method === 'network.beforeRequestSent'
            ? blockedRequestOf(frame.params)
            : undefined
        if (blocked) {
          listener(blocked)
        }
      })
    },
    removeIntercept: (intercept) =>
      send('network.removeIntercept', { intercept }),
    provideResponse: (params) => send('network.provideResponse', params),
    continueRequest: (request) => send('network.continueRequest', { request }),
    failRequest: (request) => send('network.failRequest', { request })
  }
}

async function sendTo(driver: unknown): Promise<BidiSend> {
  const bidi = await seleniumBidi(driver)
  if (!bidi) {
    throw new Error('the session offers no WebDriver BiDi')
  }
  return bidiSender(bidi)
}

/**
 * An ordered replay's page calls on a selenium-webdriver driver: its steps through `run` (the adapter's unpatched
 * script call, so they never become rows) and its preload over the driver's BiDi connection.
 */
export function seleniumOrderPage(
  driver: unknown,
  run: (script: string, args: unknown[]) => Promise<unknown>
): OrderPage {
  return {
    async step(step) {
      // The page is untrusted, so its answer is checked rather than cast.
      const result = await run(ORDER_REPLAY_EXPRESSION, [step])
      return isOrderReplayResult(result) ? result : undefined
    },
    async addPreloadScript(functionDeclaration) {
      const { script } = await (
        await sendTo(driver)
      )('script.addPreloadScript', { functionDeclaration })
      if (typeof script !== 'string') {
        throw new Error('script.addPreloadScript answered without a script id')
      }
      return script
    },
    removePreloadScript: async (script) =>
      (await sendTo(driver))('script.removePreloadScript', { script })
  }
}
