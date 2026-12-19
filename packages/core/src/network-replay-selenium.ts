import {
  isOrderReplayResult,
  ORDER_REPLAY_EXPRESSION
} from '@wdio/devtools-shared'

import { blockedRequestOf, type InterceptTransport } from './network-replay.js'
import type { OrderPage } from './ordered-replay.js'

/** selenium-webdriver's BiDi connection (`driver.getBidi()`), cast at this boundary: the module ships no types. */
interface SeleniumBidi {
  send(command: { method: string; params: unknown }): Promise<unknown>
  subscribe(events: string | string[]): Promise<unknown>
  socket: {
    on(event: 'message', listener: (raw: unknown) => void): void
    off(event: 'message', listener: (raw: unknown) => void): void
  }
}

function isSeleniumBidi(value: unknown): value is SeleniumBidi {
  const bidi = value as Partial<SeleniumBidi> | undefined
  return (
    typeof bidi?.send === 'function' &&
    typeof bidi.subscribe === 'function' &&
    typeof bidi.socket?.on === 'function'
  )
}

// selenium-webdriver resolves an error reply rather than rejecting it, and older versions resolve the whole reply.
async function sendOrThrow(
  bidi: SeleniumBidi,
  method: string,
  params: unknown
): Promise<{ intercept?: string; script?: string }> {
  const reply = (await bidi.send({ method, params })) as {
    type?: string
    error?: string
    message?: string
    result?: { intercept?: string; script?: string }
    intercept?: string
    script?: string
  }
  if (reply?.type === 'error') {
    throw new Error(`${method}: ${reply.error} ${reply.message ?? ''}`.trim())
  }
  return reply?.result ?? reply ?? {}
}

async function seleniumBidi(
  driver: unknown
): Promise<SeleniumBidi | undefined> {
  const getBidi = (driver as { getBidi?: () => Promise<unknown> })?.getBidi
  if (typeof getBidi !== 'function') {
    return undefined
  }
  const bidi = await getBidi.call(driver)
  return isSeleniumBidi(bidi) ? bidi : undefined
}

/** The replay transport over a selenium-webdriver driver's BiDi connection, or undefined when it has none. */
export async function seleniumInterceptTransport(
  driver: unknown
): Promise<InterceptTransport | undefined> {
  const bidi = await seleniumBidi(driver)
  if (!bidi) {
    return undefined
  }
  return {
    async addIntercept(params) {
      await bidi.subscribe('network.beforeRequestSent')
      const { intercept } = await sendOrThrow(
        bidi,
        'network.addIntercept',
        params
      )
      if (!intercept) {
        throw new Error('network.addIntercept answered without an intercept id')
      }
      return intercept
    },
    onBlockedRequest(listener) {
      const onMessage = (raw: unknown) => {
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
      }
      bidi.socket.on('message', onMessage)
      return () => {
        bidi.socket.off('message', onMessage)
      }
    },
    removeIntercept: (intercept) =>
      sendOrThrow(bidi, 'network.removeIntercept', { intercept }),
    provideResponse: (params) =>
      sendOrThrow(bidi, 'network.provideResponse', params),
    continueRequest: (request) =>
      sendOrThrow(bidi, 'network.continueRequest', { request }),
    failRequest: (request) =>
      sendOrThrow(bidi, 'network.failRequest', { request })
  }
}

async function bidiOf(driver: unknown): Promise<SeleniumBidi> {
  const bidi = await seleniumBidi(driver)
  if (!bidi) {
    throw new Error('the session offers no WebDriver BiDi')
  }
  return bidi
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
      const { script } = await sendOrThrow(
        await bidiOf(driver),
        'script.addPreloadScript',
        { functionDeclaration }
      )
      if (!script) {
        throw new Error('script.addPreloadScript answered without a script id')
      }
      return script
    },
    removePreloadScript: async (script) =>
      sendOrThrow(await bidiOf(driver), 'script.removePreloadScript', {
        script
      })
  }
}
