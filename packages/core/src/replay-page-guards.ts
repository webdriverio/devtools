import { replayGuardOf, replayGuardPreload } from '@wdio/devtools-shared'

import {
  BIDI_SETUP_TIMEOUT_MS,
  type CaptureCallLog
} from './capture-call-guard.js'
import { errorMessage } from './error.js'
import type { OrderPage } from './ordered-replay.js'
import type { ReplayRecording } from './replay-recording.js'
import { withTimeout } from './with-timeout.js'

/** The guard preloads a replay registers on its sessions' pages, so a page refuses any fetch or XHR the recording does
 *  not have before it leaves (a ChromeDriver session cannot hold every request at the intercept to decide). */
export class ReplayPageGuards {
  #registered: { page: OrderPage; id: string }[] = []

  async add(
    page: OrderPage,
    recording: ReplayRecording,
    log: CaptureCallLog
  ): Promise<void> {
    const adding = page.addPreloadScript(
      replayGuardPreload(replayGuardOf(recording))
    )
    let late = false
    try {
      const id = await withTimeout(
        adding,
        BIDI_SETUP_TIMEOUT_MS,
        undefined,
        () => {
          late = true
        }
      )
      if (id !== undefined) {
        this.#registered.push({ page, id })
        return
      }
    } catch (err) {
      log(
        'warn',
        `replay: the page cannot refuse requests the recording does not have (${errorMessage(err)}); they reach the server`
      )
      return
    }
    if (late) {
      log(
        'warn',
        'replay: the page guard was not registered in time, so requests the recording does not have may reach the server'
      )
      // A preload that registers after all would outlive the run in a kept session.
      void adding
        .then((id) => page.removePreloadScript(id))
        .catch((err) =>
          log(
            'info',
            `replay: a late guard preload was not removed (${errorMessage(err)})`
          )
        )
    }
  }

  /** Removes every guard preload, so a session kept open serves the next run's requests unguarded. */
  async removeAll(log: CaptureCallLog): Promise<void> {
    await Promise.all(
      this.#registered
        .splice(0)
        .map(({ page, id }) =>
          withTimeout(
            page.removePreloadScript(id),
            BIDI_SETUP_TIMEOUT_MS,
            undefined
          ).catch((err) =>
            log(
              'info',
              `replay: guard preload ${id} not removed (${errorMessage(err)})`
            )
          )
        )
    )
  }
}
