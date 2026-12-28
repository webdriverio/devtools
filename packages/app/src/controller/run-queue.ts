import {
  RUN_OVERTAKEN_STATUS,
  TESTS_API,
  type RunnerRequestBody
} from '@wdio/devtools-shared'

import { notifyRefusal, postToRunner } from './runner-api.js'

/** Told when a queue starts and when its last run has started. */
export const RUN_QUEUE_EVENT = 'app-run-queue'

let queue = 0
let waiting = false

/** Whether more runs are to come: between two of them nothing runs, and yet it is not over. */
export const runsWaiting = (): boolean => waiting

function tell(now: boolean): void {
  waiting = now
  window.dispatchEvent(new CustomEvent(RUN_QUEUE_EVENT))
}

/** Starts one run after the other. The backend answers each once it has started, and refuses it when a stop or another run came first. */
export async function runInTurn(
  requests: readonly RunnerRequestBody[]
): Promise<void> {
  const own = ++queue
  tell(true)
  for (const request of requests) {
    const refusal = await postToRunner(TESTS_API.run, {
      ...request,
      afterRun: true
    })
    if (own !== queue) {
      return
    }
    if (refusal) {
      if (refusal.status !== RUN_OVERTAKEN_STATUS) {
        notifyRefusal(refusal)
      }
      break
    }
  }
  tell(false)
}
