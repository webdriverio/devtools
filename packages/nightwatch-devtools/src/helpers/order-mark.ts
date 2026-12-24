// A command's place in the page's order, in the queue just before the command runs: with recordOrder on, the page's
// mark there; in an ordered replay, the wait there for the recorded events the command came after.

import logger from '@wdio/logger'
import {
  type CommandWaits,
  type PageShots,
  afterOrderedCommand,
  beginPageScript,
  errorMessage,
  marksCommand,
  orderedReplay,
  PAGE_SCRIPT_COMMANDS,
  placeCommand,
  prepareReplayPages,
  readOrderMark,
  recordsOrder,
  seleniumOrderPage
} from '@wdio/devtools-core'

import { INTERNAL_COMMANDS_TO_IGNORE } from '../constants.js'
import { readsElement } from './assertTarget.js'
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

/**
 * Whether what the recording's page saw while the command ran is released after its start: a wait that polls the page
 * itself (`waitForElementVisible`), and a poll inside a wait, whose folded row keeps its first poll's place and start.
 * An element read, whose lookup Nightwatch retries in its own transport until the element is there, is given it only
 * when its recording noted where it returned, so an older recording's read is not moved past what it read. A
 * `waitUntil` polls through commands of its own, which release it.
 */
function releasesWhileWaiting(cmd: PendingCommand): CommandWaits {
  if (
    cmd.parent !== undefined ||
    (cmd.wait !== undefined && cmd.methodName !== 'waitUntil')
  ) {
    return true
  }
  return readsElement(cmd.methodName) ? 'when-recorded' : false
}

/**
 * Recording, when an element read returns: the page's mark then (`pageSeqEnd`), so a replay releases while the read
 * waits only what the page saw before it returned. Undefined for any other command, or when the run records no order.
 * shortcut: the mark is read one WebDriver round trip after the element's value, as Selenium's and Python's end marks
 * are, so a page event in that gap is released before the read in a replay. WebDriver answers an element read and a
 * script only in separate requests; reading both in one needs the read redone as a script, which can return another
 * value than WebDriver's read does.
 */
export function markWhereReturned(
  browser: NightwatchBrowser,
  cmd: PendingCommand
): Promise<void> | undefined {
  if (!recordsOrder() || !cmd.pageSeq || !readsElement(cmd.methodName)) {
    return undefined
  }
  return readOrderMark(
    (expression) => webdriverExecute(browser, expression),
    (error) => log.debug(`order mark not read: ${errorMessage(error)}`)
  ).then((mark) => {
    cmd.pageSeqEnd = mark
  })
}

/** Before the collector's preload, which reads what this sets at document start, in a replayed rerun: guards the
 *  session's pages against requests the recording does not have and, when the run recorded its order, readies them to
 *  replay in it. A no-op outside a replay. */
export async function prepareReplaySession(
  browser: NightwatchBrowser
): Promise<void> {
  const driver = (browser as { driver?: unknown }).driver
  if (!driver) {
    return
  }
  await prepareReplayPages(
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
  session: {
    isNativeAppSession: boolean
    rowShots?: Pick<PageShots, 'beforeChange'>
  }
): void {
  const perform = (browser as { perform?: unknown }).perform
  if (
    !(recordsOrder() || orderedReplay()) ||
    session.isNativeAppSession ||
    typeof perform !== 'function'
  ) {
    return
  }
  if (!placesCommand(cmd)) {
    // A test script the recording did not place: its page's requests are answered at once until its callback.
    if (orderedReplay() && PAGE_SCRIPT_COMMANDS.has(cmd.methodName)) {
      perform.call(browser, beginPageScript)
    }
    return
  }
  // Nightwatch awaits a promise an argument-less perform callback returns, before the next command runs.
  perform.call(browser, async () => {
    // The command waits for these anyway; waited for after the mark, the page would move on in between.
    await session.rowShots?.beforeChange()
    const { pageSeq: mark, placedAt } = await placeCommand(
      cmd.methodName,
      releasesWhileWaiting(cmd),
      () =>
        readOrderMark(
          (expression) => webdriverExecute(browser, expression),
          (error) => log.debug(`order mark not read: ${errorMessage(error)}`)
        )
    )
    cmd.placedAt = placedAt
    // A wait's running row closes with its own start, so it moves too.
    if (cmd.wait) {
      cmd.wait.row.startTime = cmd.placedAt
    }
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

/**
 * A test script (`execute`, `executeAsync`), which the proxy leaves unwrapped and the recording does not place: in an
 * ordered replay its page's requests are answered at once while it runs, through `perform()`s queued on either side of
 * it, since a script waiting on a held request would otherwise wait for a command that cannot come until it ends.
 */
export function runPageScript(
  browser: NightwatchBrowser,
  methodName: string,
  run: () => unknown
): unknown {
  const perform = (browser as { perform?: unknown }).perform
  if (!orderedReplay() || typeof perform !== 'function') {
    return run()
  }
  perform.call(browser, beginPageScript)
  const result = run()
  perform.call(browser, () => afterOrderedCommand(methodName))
  return result
}

/** Whether a command the proxy leaves unwrapped (`INTERNAL_COMMANDS_TO_IGNORE`) is a test script that `runPageScript`
 *  still has to see. A script command the proxy wraps reaches the replay through its own command hooks. */
export const isPageScript = (methodName: string) =>
  PAGE_SCRIPT_COMMANDS.has(methodName) &&
  (INTERNAL_COMMANDS_TO_IGNORE as readonly string[]).includes(methodName)

/** Wraps a test script command the proxy leaves unwrapped, so an ordered replay sees it run; false for any other. */
export function wrapPageScript(
  browser: NightwatchBrowser,
  methods: Record<string, (...args: unknown[]) => unknown>,
  methodName: string
): boolean {
  if (!isPageScript(methodName)) {
    return false
  }
  const script = methods[methodName].bind(browser)
  methods[methodName] = (...args: unknown[]) =>
    runPageScript(browser, methodName, () => script(...args))
  return true
}
