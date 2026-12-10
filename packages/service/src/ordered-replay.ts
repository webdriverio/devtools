import {
  orderedReplay,
  prepareOrderedReplay,
  waitsOnPage
} from '@wdio/devtools-core'
import logger from '@wdio/logger'

import { wdioOrderPage } from './network-replay.js'

const log = logger('@wdio/devtools-service:ordered-replay')
const logTo = (level: 'info' | 'warn', message: string) => log[level](message)

/** Before the collector's preload: readies the session to replay a run that recorded its order (no-op otherwise). */
export async function prepareOrderedSession(
  browser: WebdriverIO.Browser
): Promise<void> {
  if (browser.isBidi) {
    await prepareOrderedReplay(wdioOrderPage(browser), logTo)
  }
}

/**
 * Where an ordered replay meets WebdriverIO's command hooks: before each top-level command it releases what the
 * recording's page saw before that command; while a wait (or a command's own implicit wait) polls the page, it
 * releases what the page saw while that command ran.
 */
export class OrderedReplayHooks {
  #topLevelWaits = false

  async beforeCommand(command: string, topLevel: boolean): Promise<void> {
    const ordered = orderedReplay()
    if (!ordered) {
      return
    }
    if (topLevel) {
      this.#topLevelWaits = waitsOnPage(command)
      await ordered.beforeCommand(command)
    } else if (this.#topLevelWaits || waitsOnPage(command)) {
      await ordered.whileWaiting()
    }
  }

  /** At a test's end: whatever the replay still holds is answered, so nothing waits on a turn that will not come. */
  endTest(): void {
    orderedReplay()?.releaseHeld()
  }
}
