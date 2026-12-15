import {
  ORDER_MARK_EXPRESSION,
  isPageSeq,
  orderRecordingPrelude,
  type PageSeq
} from '@wdio/devtools-shared'

// The run's `recordOrder` option, set by an adapter before it loads the collector source.
let recording = false

export function configureOrderRecording(enabled: boolean | undefined): void {
  recording = enabled === true
}

export function recordsOrder(): boolean {
  return recording
}

/** The collector source with the order recorder switched on ahead of it, when the run records order. */
export function withOrderRecording(source: string): string {
  return recording ? `${orderRecordingPrelude()}${source}` : source
}

/** Commands on an open alert, by each framework's name for them: a page script would dismiss the alert first. */
const ALERT_COMMANDS: ReadonlySet<string> = new Set([
  'getAlertText',
  'acceptAlert',
  'dismissAlert',
  'sendAlertText',
  'setAlertText',
  'setAlertValue',
  'isAlertOpen'
])

/** Whether a command can be marked: not one acting on an alert, which a page call would close. */
export function marksCommand(command: string): boolean {
  return !ALERT_COMMANDS.has(command)
}

/** Where the page is in its event order, read through the adapter's own script call; undefined when the page cannot say (no recorder yet, a closed window, a call cut off). */
export async function readOrderMark(
  runScript: (expression: string) => Promise<unknown>,
  onFailure?: (error: unknown) => void
): Promise<PageSeq | undefined> {
  try {
    const mark = await runScript(ORDER_MARK_EXPRESSION)
    return isPageSeq(mark) ? mark : undefined
  } catch (error) {
    onFailure?.(error)
    return undefined
  }
}
