import type { TESTS_API } from '@wdio/devtools-shared'
import {
  NOTHING_TO_REPLAY_STATUS,
  type RunnerRequestBody
} from '@wdio/devtools-shared'
import { notifyApp, refusalReason } from './baseline-api.js'

type RunnerPath = typeof TESTS_API.run | typeof TESTS_API.stop

export interface RunnerRefusal {
  /** The backend's status, or 0 when it could not be reached. */
  status: number
  reason: string
}

/** Posts to the test runner; a refusal comes back with its status and reason. */
export async function postToRunner(
  path: RunnerPath,
  body: RunnerRequestBody | Record<string, never>
): Promise<RunnerRefusal | undefined> {
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
    return response.ok
      ? undefined
      : { status: response.status, reason: await refusalReason(response) }
  } catch (error) {
    console.error('Failed to communicate with backend', error)
    return { status: 0, reason: (error as Error).message }
  }
}

/** Shows a runner refusal in the dashboard's notice: a replay with nothing to serve is a choice to make, not an error. */
export function notifyRefusal(refusal: RunnerRefusal): void {
  notifyApp(
    refusal.status === NOTHING_TO_REPLAY_STATUS
      ? `${refusal.reason} Nothing was rerun; Rerun live runs it against the server.`
      : `Test runner error: ${refusal.reason}`
  )
}

/** Whether a replay was refused only because the baseline recorded nothing this browser can be served. */
export function isNothingToReplay(
  refusal: RunnerRefusal | undefined
): refusal is RunnerRefusal {
  return refusal?.status === NOTHING_TO_REPLAY_STATUS
}
