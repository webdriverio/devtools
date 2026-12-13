import {
  ORDER_MARK_EXPRESSION,
  isPageSeq,
  type PageSeq
} from '@wdio/devtools-shared'
import logger from '@wdio/logger'

import { readWithin } from './capture-calls.js'

const log = logger('@wdio/devtools-service:order-mark')

/** Commands on an open alert: a page script would dismiss it first. */
const ALERT_COMMANDS: ReadonlySet<string> = new Set([
  'getAlertText',
  'acceptAlert',
  'dismissAlert',
  'sendAlertText',
  'isAlertOpen'
])

/** Whether a command can be marked: not one acting on an alert, which a page call would close. */
export function marksCommand(command: string): boolean {
  return !ALERT_COMMANDS.has(command)
}

/** Where the page is in its event order before a command runs, or undefined when it cannot say (no collector yet, a closed window). */
export async function readOrderMark(
  browser: WebdriverIO.Browser
): Promise<PageSeq | undefined> {
  try {
    // Bounded like the other pre-command probes: a tab whose BiDi never answers must not hold the command.
    const mark: unknown = await readWithin(
      browser,
      () => browser.execute(ORDER_MARK_EXPRESSION),
      'order mark'
    )
    return isPageSeq(mark) ? mark : undefined
  } catch (error) {
    log.debug(`order mark not read: ${(error as Error).message}`)
    return undefined
  }
}
