import {
  afterOrderedCommand,
  beforeOrderedCommand,
  drainReplayedTest,
  orderedReplay,
  PAGE_SCRIPT_COMMANDS,
  prepareReplayPages,
  sendReplayReport
} from '@wdio/devtools-core'
import { isWaitCommand } from '@wdio/devtools-shared'
import logger from '@wdio/logger'

import { wdioOrderPage } from './network-replay.js'

const log = logger('@wdio/devtools-service:ordered-replay')
const logTo = (level: 'info' | 'warn', message: string) => log[level](message)

/** Before the collector's preload, in a replayed rerun: guards the session's pages against requests the recording does
 *  not have and, when the run recorded its order, readies them to replay in it. A no-op outside a replay. */
export async function prepareReplaySession(
  browser: WebdriverIO.Browser
): Promise<void> {
  if (browser.isBidi) {
    await prepareReplayPages(wdioOrderPage(browser), logTo)
  }
}

/**
 * Where an ordered replay meets WebdriverIO's hooks: before each top-level command it releases what the recording's
 * page saw before that command; while a wait, a command's own implicit wait or an `expect` matcher polls the page, it
 * releases what the page saw while that command ran. A matcher is placed by its row, `expect.<matcher>`, into which
 * the recorded run folded the matcher's read.
 */
export class OrderedReplayHooks {
  #topLevelWaits = false
  #inAssertion = false
  #script: string | undefined

  async beforeCommand(command: string, topLevel: boolean): Promise<void> {
    const ordered = orderedReplay()
    if (!ordered) {
      return
    }
    if (topLevel && !this.#inAssertion) {
      this.#topLevelWaits = isWaitCommand(command)
      await beforeOrderedCommand(command)
      if (PAGE_SCRIPT_COMMANDS.has(command)) {
        this.#script = command
      }
    } else if (
      this.#inAssertion ||
      this.#topLevelWaits ||
      isWaitCommand(command)
    ) {
      await ordered.whileWaiting()
    }
  }

  /** The test's script ended: its page's requests wait for their turn again. */
  afterCommand(command: string): void {
    if (command === this.#script) {
      this.#script = undefined
      afterOrderedCommand(command)
    }
  }

  /** An `expect` matcher starts: the reads it polls with are its own, not the commands the recording placed after it. */
  async beginAssertion(matcherName: string): Promise<void> {
    const ordered = orderedReplay()
    if (!ordered) {
      return
    }
    this.#inAssertion = true
    this.#topLevelWaits = false
    await ordered.beforeCommand(`expect.${matcherName}`)
  }

  endAssertion(): void {
    this.#inAssertion = false
  }

  /** At a test's end: what the replay holds is answered and the page drained. The report follows once every session has. */
  async endTest(drain?: () => Promise<unknown>): Promise<void> {
    this.#inAssertion = false
    this.#script = undefined
    await drainReplayedTest(drain)
  }

  sendReport(capturer: Parameters<typeof sendReplayReport>[0]): Promise<void> {
    return sendReplayReport(capturer)
  }
}
