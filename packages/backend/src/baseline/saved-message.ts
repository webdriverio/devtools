import {
  BASELINE_WS_SCOPE,
  type BaselineSavedWsPayload,
  type PreservedAttempt,
  type SocketMessage
} from '@wdio/devtools-shared'

/** The frame that tells every dashboard a baseline was stored or updated. */
export function baselineSavedMessage(attempt: PreservedAttempt): string {
  const data: BaselineSavedWsPayload = { testUid: attempt.testUid, attempt }
  const message: SocketMessage<typeof BASELINE_WS_SCOPE.saved> = {
    scope: BASELINE_WS_SCOPE.saved,
    data
  }
  return JSON.stringify(message)
}
