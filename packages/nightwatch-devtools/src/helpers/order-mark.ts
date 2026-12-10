// A command's place in the page's order, in the queue just before the command runs: with recordOrder on, the page's
// mark there; in an ordered replay, the wait there for the recorded events the command came after.

import logger from '@wdio/logger'
import {
  beforeOrderedCommand,
  errorMessage,
  marksCommand,
  orderedReplay,
  prepareOrderedReplay,
  readOrderMark,
  recordsOrder,
  seleniumOrderPage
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

/** Before the collector's preload, whose replay mode reads the switch this sets at document start: readies a replayed
 *  rerun of a run that recorded its order to replay in it. A no-op for any other run. */
export async function prepareOrderedSession(
  browser: NightwatchBrowser
): Promise<void> {
  const driver = (browser as { driver?: unknown }).driver
  if (!driver) {
    return
  }
  await prepareOrderedReplay(
    seleniumOrderPage(driver, (script, args) =>
      webdriverExecute(browser, script, args)
    ),
    (level, message) => log[level](message)
  )
}

/** Queues the command's place in a `perform()` right before it, over the raw transport: the proxy sees the command at enqueue, and a `browser.execute` would queue behind it. In an ordered replay the recorded events before it are released first, then, recording, the mark is read. */
export function markBeforeCommand(
  browser: NightwatchBrowser,
  cmd: PendingCommand,
  session: { isNativeAppSession: boolean }
): void {
  const perform = (browser as { perform?: unknown }).perform
  if (
    !(recordsOrder() || orderedReplay()) ||
    session.isNativeAppSession ||
    typeof perform !== 'function' ||
    !placesCommand(cmd)
  ) {
    return
  }
  // Nightwatch awaits a promise an argument-less perform callback returns, before the next command runs.
  perform.call(browser, async () => {
    // A wait polls the page, so what the recording's page saw while it ran is released too.
    await beforeOrderedCommand(cmd.methodName, cmd.wait !== undefined)
    if (!recordsOrder()) {
      return
    }
    const mark = await readOrderMark(
      (expression) => webdriverExecute(browser, expression),
      (error) => log.debug(`order mark not read: ${errorMessage(error)}`)
    )
    if (!mark) {
      return
    }
    cmd.pageSeq = mark
    // A wait's row is already sent, running; its close sends the row with the mark.
    if (cmd.wait) {
      cmd.wait.row.pageSeq = mark
    }
  })
}
