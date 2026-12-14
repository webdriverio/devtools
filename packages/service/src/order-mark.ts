import {
  errorMessage,
  readOrderMark as readMarkWith
} from '@wdio/devtools-core'
import type { PageSeq } from '@wdio/devtools-shared'
import logger from '@wdio/logger'

import { readWithin } from './capture-calls.js'

const log = logger('@wdio/devtools-service:order-mark')

/** Where the page is in its event order before a command runs, or undefined when it cannot say (no collector yet, a closed window). */
export function readOrderMark(
  browser: WebdriverIO.Browser
): Promise<PageSeq | undefined> {
  return readMarkWith(
    // Bounded like the other pre-command probes: a tab whose BiDi never answers must not hold the command.
    (expression) =>
      readWithin(browser, () => browser.execute(expression), 'order mark'),
    (error) => log.debug(`order mark not read: ${errorMessage(error)}`)
  )
}
