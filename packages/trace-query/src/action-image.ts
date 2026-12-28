import type { TracePlayerData } from '@wdio/devtools-shared'
import { captureSource, snapshotSourceOf } from './capture-source.js'
import { MAX_SCREENSHOT_BYTES } from './constants.js'
import type { TraceState } from './open-trace.js'
import type { CaptureSource } from './types.js'

type Frame = TracePlayerData['frames'][number]

/** Where an action's image is stored, with the capture's time and, for a claimed capture, the action that took it. */
interface ImageEntry {
  entry: string
  timestamp: number
  ownerCallId?: string
}

/** The screencast frames no action claimed, by time, earlier position first among frames of one time; built once per lookup pass. */
export function unclaimedFrames(data: TracePlayerData): Frame[] {
  // A frame that is some action's capture is left out: the writer's claims already said none is at or before an unclaimed action.
  const claimed = new Set(
    Object.values(data.snapshotSources ?? {}).map(({ entry }) => entry)
  )
  return data.frames
    .filter((frame) => !claimed.has(frame.entry))
    .sort((a, b) => a.timestamp - b.timestamp)
}

/** The latest frame at or before `timestamp`, the earliest-listed of those sharing its time, as the player's `nearestFrame` picks it. */
function latestAtOrBefore(
  frames: readonly Frame[],
  timestamp: number
): Frame | undefined {
  let low = 0
  let high = frames.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (frames[middle]!.timestamp <= timestamp) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  if (low === 0) {
    return undefined
  }
  let at = low - 1
  while (at > 0 && frames[at - 1]!.timestamp === frames[at]!.timestamp) {
    at--
  }
  return frames[at]
}

/** The stored image an action shows: its claimed capture, else the latest unclaimed frame at or before it, never a later one. */
export function imageEntryFor(
  data: TracePlayerData,
  frames: readonly Frame[],
  callId: string,
  timestamp: number
): ImageEntry | undefined {
  const claimed = snapshotSourceOf(data, callId)
  if (claimed?.entry) {
    const { timestamp: taken, ownerCallId } = claimed.picture ?? claimed
    return { entry: claimed.entry, timestamp: taken, ownerCallId }
  }
  const frame = latestAtOrBefore(frames, timestamp)
  return frame && { entry: frame.entry, timestamp: frame.timestamp }
}

/** The image of the capture an action shows, the same one `traceSnapshot` names, with where that capture came from. */
export function imageFor(
  state: TraceState,
  callId: string,
  timestamp: number
): { entry: string; capture: CaptureSource } | undefined {
  const found = imageEntryFor(
    state.data,
    unclaimedFrames(state.data),
    callId,
    timestamp
  )
  return (
    found && {
      entry: found.entry,
      capture: captureSource(state, callId, found.timestamp, found.ownerCallId)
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
