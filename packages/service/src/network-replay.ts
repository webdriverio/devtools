import {
  blockedRequestOf,
  type InterceptTransport,
  type PropagationTransport,
  type OrderPage
} from '@wdio/devtools-core'
import {
  ORDER_REPLAY_EXPRESSION,
  isOrderReplayResult
} from '@wdio/devtools-shared'

/** The replay transport over WebdriverIO's own BiDi commands and events. */
export function wdioInterceptTransport(
  browser: WebdriverIO.Browser
): InterceptTransport {
  return {
    async addIntercept(params) {
      const { intercept } = await browser.networkAddIntercept(params)
      return intercept
    },
    onBlockedRequest(listener) {
      const onEvent = (event: Parameters<typeof blockedRequestOf>[0]) => {
        const blocked = blockedRequestOf(event)
        if (blocked) {
          listener(blocked)
        }
      }
      browser.on('network.beforeRequestSent', onEvent)
      return () => browser.off('network.beforeRequestSent', onEvent)
    },
    removeIntercept: (intercept) =>
      browser.networkRemoveIntercept({ intercept }),
    provideResponse: (params) => browser.networkProvideResponse(params),
    continueRequest: (request) => browser.networkContinueRequest({ request }),
    failRequest: (request) => browser.networkFailRequest({ request })
  }
}

/** The propagation transport: the replay's intercept and event, with `continueRequest` taking the headers to send on. */
export function wdioPropagationTransport(
  browser: WebdriverIO.Browser
): PropagationTransport {
  return {
    ...wdioInterceptTransport(browser),
    continueRequest: (params) => browser.networkContinueRequest(params)
  }
}

/** The page calls an ordered replay makes, over WebdriverIO's own commands. */
export function wdioOrderPage(browser: WebdriverIO.Browser): OrderPage {
  return {
    async step(step) {
      // The page is untrusted, so its answer is checked rather than cast.
      const result: unknown = await browser.execute(
        ORDER_REPLAY_EXPRESSION,
        step
      )
      return isOrderReplayResult(result) ? result : undefined
    },
    async addPreloadScript(functionDeclaration) {
      const { script } = await browser.scriptAddPreloadScript({
        functionDeclaration
      })
      return script
    },
    removePreloadScript: (script) =>
      browser.scriptRemovePreloadScript({ script })
  }
}
