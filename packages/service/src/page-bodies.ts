import logger from '@wdio/logger'
import {
  BIDI_SETUP_TIMEOUT_MS,
  withTimeout,
  type AddDataCollectorParams,
  type BytesValue,
  type GetDataParams,
  type PageBodies,
  type PageBodyCommands
} from '@wdio/devtools-core'

const log = logger('@wdio/devtools-service:page-bodies')

/** The data-collector commands a WebdriverIO client exposes from 10.x; an older client has neither. */
interface DataCollectorClient {
  networkAddDataCollector?(
    params: AddDataCollectorParams
  ): Promise<{ collector?: string }>
  networkGetData?(params: GetDataParams): Promise<{ bytes?: BytesValue }>
}

/** WebdriverIO's own BiDi commands for page bodies, or undefined on a client that predates data collectors. */
export function wdioPageBodyCommands(
  browser: WebdriverIO.Browser
): PageBodyCommands | undefined {
  // Narrowed to the two optional commands, since WebdriverIO 9's types do not declare them.
  const client = browser as unknown as DataCollectorClient
  const { networkAddDataCollector, networkGetData } = client
  if (
    typeof networkAddDataCollector !== 'function' ||
    typeof networkGetData !== 'function'
  ) {
    return undefined
  }
  return {
    addDataCollector: async (params) =>
      (await networkAddDataCollector.call(client, params)).collector,
    getData: async (params) => (await networkGetData.call(client, params)).bytes
  }
}

/** Registers this session's collector, within a ceiling: the session waits on it, and the HTML is all it adds. */
export function startPageBodies(
  browser: WebdriverIO.Browser,
  pageBodies: PageBodies
): Promise<boolean> {
  return withTimeout(
    pageBodies.start(
      browser.isBidi ? wdioPageBodyCommands(browser) : undefined,
      (level, message) => log[level](message)
    ),
    BIDI_SETUP_TIMEOUT_MS,
    false,
    () =>
      log.warn(
        'page bodies: network.addDataCollector did not answer; page loads are listed without their HTML'
      )
  )
}
