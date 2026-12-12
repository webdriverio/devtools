import {
  BASELINE_API,
  type BaselineClearRequest,
  type BaselinePreserveRequest,
  type RunnerRequestBody
} from '@wdio/devtools-shared'

/** Shows a message in the dashboard's notice (`wdio-devtools-app-notice`). */
export function notifyApp(message: string): void {
  window.dispatchEvent(new CustomEvent('app-logs', { detail: message }))
}

/** Asks the explorer, which knows how to launch a test, to rerun a preserved test against its baseline. */
export const BASELINE_RERUN_EVENT = 'app-baseline-rerun'

export interface BaselineRerunDetail {
  testUid: string
  /** Serve the baseline's recorded responses instead of the live server. */
  replay: boolean
  /** With `replay`, of a baseline that recorded its order: check each step against it (strict mode). */
  strict?: boolean
}

export function requestBaselineRerun(detail: BaselineRerunDetail): void {
  window.dispatchEvent(
    new CustomEvent<BaselineRerunDetail>(BASELINE_RERUN_EVENT, { detail })
  )
}

const postJson = (path: string, body: unknown) =>
  fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })

/** The backend's `{ error }` reason, or its raw answer when it sent none. */
export async function refusalReason(response: Response): Promise<string> {
  const text = await response.text()
  try {
    const { error } = JSON.parse(text) as { error?: unknown }
    return typeof error === 'string' ? error : text
  } catch {
    return text || `the backend answered ${response.status}`
  }
}

/** Snapshots this entry's current run as the baseline Compare holds, of `sessionId` in a run that tags its sessions; false, with the reason shown, when it could not. */
export async function preserveRun(
  entry: Pick<RunnerRequestBody, 'uid' | 'entryType'>,
  sessionId?: string
): Promise<boolean> {
  try {
    const body: BaselinePreserveRequest = {
      testUid: entry.uid,
      scope: entry.entryType,
      ...(sessionId ? { sessionId } : {})
    }
    const response = await postJson(BASELINE_API.preserve, body)
    if (!response.ok) {
      notifyApp(`Failed to preserve baseline: ${await refusalReason(response)}`)
      return false
    }
    return true
  } catch (error) {
    notifyApp(`Preserve error: ${(error as Error).message}`)
    return false
  }
}

/** Drops a test's baseline; best-effort, as the backend's broadcast is what updates every dashboard. */
export async function clearBaseline(testUid: string): Promise<void> {
  try {
    const body: BaselineClearRequest = { testUid }
    await postJson(BASELINE_API.clear, body)
  } catch {
    // The baseline stays until the next plain run drops it.
  }
}
