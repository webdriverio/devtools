import { blockedRequestOf, type InterceptTransport } from '@wdio/devtools-core'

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
      browser.on('network.beforeRequestSent', (event) => {
        const blocked = blockedRequestOf(event)
        if (blocked) {
          listener(blocked)
        }
      })
    },
    removeIntercept: (intercept) =>
      browser.networkRemoveIntercept({ intercept }),
    provideResponse: (params) => browser.networkProvideResponse(params),
    continueRequest: (request) => browser.networkContinueRequest({ request })
  }
}
