import {
  imageBytesDimensions,
  imageBytesMime,
  type ImageSize
} from '@wdio/devtools-shared'
import { imageFor, storedImage } from './action-image.js'
import { actionByCallId } from './actions.js'
import { positiveInteger } from './budget.js'
import {
  API_IMAGE_MAX_EDGE,
  IMAGE_PIXELS_PER_TOKEN,
  MAX_LIST_TEXT_CHARS,
  SCREENSHOT_MAX_EDGE
} from './constants.js'
import { traceStateOf } from './open-trace.js'
import { returnedText } from './returned-text.js'
import type {
  TraceHandle,
  TraceScreenshot,
  TraceScreenshotRequest
} from './types.js'

function fitWithin(size: ImageSize, maxEdge: number): ImageSize {
  const scale = Math.min(1, maxEdge / Math.max(size.width, size.height))
  return {
    width: Math.max(1, Math.round(size.width * scale)),
    height: Math.max(1, Math.round(size.height * scale))
  }
}

/** The screenshot at an action, its stored bytes and the size to downscale them to, or why they did not come back; undefined when nothing was taken at or before it. */
export async function traceScreenshot(
  handle: TraceHandle,
  callId: string,
  request: TraceScreenshotRequest = {}
): Promise<TraceScreenshot | undefined> {
  const maxEdge = positiveInteger(
    'maxEdge',
    request.maxEdge ?? SCREENSHOT_MAX_EDGE
  )
  const state = traceStateOf(handle)
  const { command } = actionByCallId(state.data, callId)
  const found = imageFor(state, callId, command.timestamp)
  if (!found) {
    return undefined
  }
  const { capture } = found
  const unavailable = (why: string) => ({
    callId,
    capture,
    unavailable: returnedText(why, {
      state,
      kind: 'screenshot-unavailable',
      maxChars: MAX_LIST_TEXT_CHARS
    })
  })
  const bytes = await storedImage(state, found.entry)
  if (!(bytes instanceof Uint8Array)) {
    return unavailable(bytes.unavailable)
  }
  const mimeType = imageBytesMime(bytes)
  const size = imageBytesDimensions(bytes)
  if (!mimeType || !size) {
    return unavailable(
      'The stored screenshot is not a PNG or JPEG image with a readable size'
    )
  }
  const fit = fitWithin(size, maxEdge)
  const billed = fitWithin(fit, API_IMAGE_MAX_EDGE)
  return {
    callId,
    capture,
    mimeType,
    bytes,
    size,
    fit,
    tokens: Math.ceil((billed.width * billed.height) / IMAGE_PIXELS_PER_TOKEN)
  }
}
