import { imageBytesDimensions, type ImageSize } from '@wdio/devtools-shared'
import { imageEntryFor, storedImage, unclaimedFrames } from './action-image.js'
import { actionTree } from './action-list.js'
import {
  BLANK_CELL_TOLERANCE,
  BLANK_EDGE_BAND,
  BLANK_GRID_LONG_EDGE,
  MAX_BLANK_CHECK_IMAGES,
  MAX_BLANK_CHECK_PIXELS,
  MAX_BLANK_RUNS,
  MAX_LIST_TEXT_CHARS
} from './constants.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import { returnedText } from './returned-text.js'
import type {
  BlankRun,
  BlankScreens,
  ReadPixelGrid,
  TraceHandle
} from './types.js'

type Rgb = readonly number[]

/** What one image was found to show: `color` for a blank screen, `reason` when it could not be read. */
interface Look {
  checked: boolean
  color?: Rgb
  reason?: string
}

/** The grid a screenshot is checked on, its long side along the image's. */
export function blankGrid(size: ImageSize): ImageSize {
  const short = BLANK_GRID_LONG_EDGE / 2
  return size.height >= size.width
    ? { width: short, height: BLANK_GRID_LONG_EDGE }
    : { width: BLANK_GRID_LONG_EDGE, height: short }
}

const hex = (rgb: Rgb) =>
  `#${rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`

const near = (a: Rgb, b: Rgb) =>
  a.every((channel, i) => Math.abs(channel - b[i]!) <= BLANK_CELL_TOLERANCE)

/** The cells inside the band on every edge, where a phone's status, gesture and navigation bars stay drawn over a blank app. */
function innerCells(rgb: Uint8Array, grid: ImageSize): Rgb[] {
  if (rgb.length !== grid.width * grid.height * 3) {
    throw new Error(
      `A ${grid.width}x${grid.height} grid needs ${grid.width * grid.height * 3} RGB bytes, got ${rgb.length}`
    )
  }
  const rows = Math.round(grid.height * BLANK_EDGE_BAND)
  const columns = Math.round(grid.width * BLANK_EDGE_BAND)
  const cells: Rgb[] = []
  for (let y = rows; y < grid.height - rows; y++) {
    for (let x = columns; x < grid.width - columns; x++) {
      const at = (y * grid.width + x) * 3
      cells.push([rgb[at]!, rgb[at + 1]!, rgb[at + 2]!])
    }
  }
  return cells
}

/** The screen's colour, each channel's median over the inner cells, when every inner cell is within the tolerance of it. */
export function blankColor(rgb: Uint8Array, grid: ImageSize): Rgb | undefined {
  const cells = innerCells(rgb, grid)
  const median = [0, 1, 2].map((channel) => {
    const values = cells.map((cell) => cell[channel]!).sort((a, b) => a - b)
    return values[Math.floor(values.length / 2)]!
  })
  return cells.every((cell) => near(cell, median)) ? median : undefined
}

async function lookAt(
  state: TraceState,
  entry: string,
  readGrid: ReadPixelGrid
): Promise<Look> {
  const bytes = await storedImage(state, entry)
  if (!(bytes instanceof Uint8Array)) {
    return { checked: false, reason: bytes.unavailable }
  }
  const size = imageBytesDimensions(bytes)
  if (!size) {
    return {
      checked: false,
      reason: 'Not a PNG or JPEG image with a readable size'
    }
  }
  if (size.width * size.height > MAX_BLANK_CHECK_PIXELS) {
    return {
      checked: false,
      reason: `${size.width}x${size.height} pixels, over the ${MAX_BLANK_CHECK_PIXELS}-pixel check limit`
    }
  }
  const grid = blankGrid(size)
  let rgb: Uint8Array
  try {
    rgb = await readGrid(bytes, grid)
  } catch (error) {
    return {
      checked: false,
      reason: `The image could not be decoded: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  return { checked: true, color: blankColor(rgb, grid) }
}

/** The distinct images, thinned evenly to the check limit keeping the first and the last, so a long trace's end is checked too. */
function sampled(entries: readonly string[]): string[] {
  if (entries.length <= MAX_BLANK_CHECK_IMAGES) {
    return [...entries]
  }
  const step = (entries.length - 1) / (MAX_BLANK_CHECK_IMAGES - 1)
  return Array.from(
    { length: MAX_BLANK_CHECK_IMAGES },
    (_, i) => entries[Math.round(i * step)]!
  )
}

/** Each top-level action that shows a screenshot, with the zip entry of its image, in one pass over a single frame index. */
function actionImages({
  data
}: TraceState): { callId: string; entry: string }[] {
  const frames = unclaimedFrames(data)
  return actionTree(data).flatMap(({ action }) => {
    const found = imageEntryFor(
      data,
      frames,
      action.callId,
      action.command.timestamp
    )
    return found ? [{ callId: action.callId, entry: found.entry }] : []
  })
}

interface OpenRun extends BlankRun {
  rgb: Rgb
}

/** Runs of blank actions of one colour; an action left unchecked neither ends a run nor joins it. */
function blankRuns(
  shown: readonly { callId: string; entry: string }[],
  looks: ReadonlyMap<string, Look>
): OpenRun[] {
  const runs: OpenRun[] = []
  let open: OpenRun | undefined
  for (const { callId, entry } of shown) {
    const look = looks.get(entry)
    if (!look?.checked) {
      continue
    }
    if (!look.color) {
      open = undefined
    } else if (open && near(open.rgb, look.color)) {
      open.to = callId
      open.actions++
    } else {
      open = {
        from: callId,
        to: callId,
        actions: 1,
        color: hex(look.color),
        rgb: look.color
      }
      runs.push(open)
    }
  }
  return runs
}

/**
 * Which actions show a blank screen, judged on the screenshot `traceScreenshot` returns for each: runs of consecutive
 * checked actions whose colours are within the tolerance of each other.
 */
export async function traceBlankScreens(
  handle: TraceHandle,
  readGrid: ReadPixelGrid
): Promise<BlankScreens> {
  const state = traceStateOf(handle)
  const shown = actionImages(state)
  const looks = new Map<string, Look>()
  for (const entry of sampled([...new Set(shown.map(({ entry }) => entry))])) {
    looks.set(entry, await lookAt(state, entry, readGrid))
  }
  const count = (test: (look: Look | undefined) => boolean) =>
    shown.filter(({ entry }) => test(looks.get(entry))).length
  const unreadable = count((look) => Boolean(look?.reason))
  const reason = [...looks.values()].find((look) => look.reason)?.reason
  const runs = blankRuns(shown, looks).map(
    ({ from, to, actions, color }): BlankRun => ({ from, to, actions, color })
  )
  const unchecked = count((look) => !look)
  return {
    checked: count((look) => Boolean(look?.checked)),
    blank: runs.reduce((total, run) => total + run.actions, 0),
    runs: runs.slice(0, MAX_BLANK_RUNS),
    ...(runs.length > MAX_BLANK_RUNS
      ? { omittedRuns: runs.length - MAX_BLANK_RUNS }
      : {}),
    ...(unchecked ? { unchecked } : {}),
    ...(unreadable
      ? {
          unreadable: {
            actions: unreadable,
            reason: returnedText(reason!, {
              state,
              kind: 'screenshot-unavailable',
              maxChars: MAX_LIST_TEXT_CHARS
            })
          }
        }
      : {})
  }
}
