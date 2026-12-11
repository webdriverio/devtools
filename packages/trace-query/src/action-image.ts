import { nearestFrame } from '@wdio/devtools-shared'
import { captureSource, snapshotSourceOf } from './capture-source.js'
import { MAX_SCREENSHOT_BYTES } from './constants.js'
import type { TraceState } from './open-trace.js'
import type { CaptureSource } from './types.js'

/** The image of the capture an action shows, the same one `traceSnapshot` names; with no claim, the latest screencast frame at or before the action, as the player picks it but never falling forward to a later one. */
export function imageFor(
  state: TraceState,
  callId: string,
  timestamp: number
): { entry: string; capture: CaptureSource } | undefined {
  const { data } = state
  const claimed = snapshotSourceOf(data, callId)
  if (claimed?.entry) {
    const capture = captureSource(
      state,
      callId,
      claimed.timestamp,
      claimed.ownerCallId
    )
    return { entry: claimed.entry, capture }
  }
  // A frame that is some action's capture is left out: the writer's claims already said none is at or before this action.
  const claimedEntries = new Set(
    Object.values(data.snapshotSources ?? {}).map(({ entry }) => entry)
  )
  const frame = nearestFrame(
    data.frames.filter(
      (candidate) =>
        candidate.timestamp <= timestamp && !claimedEntries.has(candidate.entry)
    ),
    timestamp
  )
  return (
    frame && {
      entry: frame.entry,
      capture: captureSource(state, callId, frame.timestamp)
    }
  )
}

export async function storedImage(
  { archive }: TraceState,
  entry: string
): Promise<Uint8Array | { unavailable: string }> {
  const declared = archive.sizeOf(entry)
  if (declared === undefined) {
    return { unavailable: 'The zip declares no size for the stored screenshot' }
  }
  if (declared > MAX_SCREENSHOT_BYTES) {
    return {
      unavailable: `The stored screenshot is ${declared} bytes, over the ${MAX_SCREENSHOT_BYTES}-byte read limit`
    }
  }
  try {
    return await archive.read(entry)
  } catch (error) {
    return {
      unavailable: `The stored screenshot could not be read: ${error instanceof Error ? error.message : String(error)}`
    }
  }
}
