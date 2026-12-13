import { orderRecordingPrelude } from '@wdio/devtools-shared'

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
