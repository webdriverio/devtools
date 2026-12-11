// A command's place in the page's recorded order, with recordOrder on: the page's mark, read in the queue just before the command runs.

import logger from '@wdio/logger'
import {
  errorMessage,
  marksCommand,
  readOrderMark,
  recordsOrder
} from '@wdio/devtools-core'

import { callsBackFromDriver } from './commandWindow.js'
import { webdriverExecute } from './webdriverHttp.js'
import type { NightwatchBrowser, PendingCommand } from '../types.js'

const log = logger('@wdio/nightwatch-devtools:order-mark')

/** Whether a call gets a mark: a user's command that reaches the page (or a wait on it), not one on an open alert. */
function placesCommand(cmd: PendingCommand): boolean {
  return (
    cmd.hasUserSource &&
    marksCommand(cmd.methodName) &&
    (cmd.wait !== undefined || callsBackFromDriver(cmd.methodName))
  )
}

/** Queues the mark read in a `perform()` right before the command, over the raw transport: the proxy sees the command at enqueue, and a `browser.execute` would queue behind it. */
export function markBeforeCommand(
  browser: NightwatchBrowser,
  cmd: PendingCommand,
  session: { isNativeAppSession: boolean }
): void {
  const perform = (browser as { perform?: unknown }).perform
  if (
    !recordsOrder() ||
    session.isNativeAppSession ||
    typeof perform !== 'function' ||
    !placesCommand(cmd)
  ) {
    return
  }
  // Nightwatch awaits a promise an argument-less perform callback returns, before the next command runs.
  perform.call(browser, () =>
    readOrderMark(
      (expression) => webdriverExecute(browser, expression),
      (error) => log.debug(`order mark not read: ${errorMessage(error)}`)
    ).then((mark) => {
      if (!mark) {
        return
      }
      cmd.pageSeq = mark
      // A wait's row is already sent, running; its close sends the row with the mark.
      if (cmd.wait) {
        cmd.wait.row.pageSeq = mark
      }
    })
  )
}
