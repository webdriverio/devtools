// Makes a reader fixture from a real trace zip: images become 1x1 marked images of the same format, all else keeps its bytes.

import { writeFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32 } from 'node:zlib'
import { strFromU8, unzipSync } from 'fflate'
import yazl from 'yazl'
import { NETWORK_CAPTURE_SOURCE } from '@wdio/devtools-shared'

import {
  REVERSE_ACTION_MAP,
  SCREENSHOT_URL_ORIGIN
} from '../../../src/trace-reader-constants.js'

import type { TraceFormatManifest } from './fixture-manifest.js'

type Entries = Record<string, Uint8Array>
type TraceEvent = Record<string, unknown> & { type?: string }

// 1x1 baseline greyscale JPEG with one Huffman code per table, which ImageIO decodes.
const TINY_JPEG = Buffer.from(
  '/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z',
  'base64'
)
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)
const PNG_SIGNATURE_LENGTH = 8
const PNG_IHDR_CHUNK_LENGTH = 25
const MARKER_KEYWORD = 'Comment'
const DATA_IMAGE_URI = /(data:image\/(?:png|jpeg);base64,)([A-Za-z0-9+/=]+)/g
// Fixed so reducing the same source twice yields the same bytes.
const ENTRY_MTIME = new Date('2026-01-01T00:00:00Z')

type ImageFormat = 'jpeg' | 'png'

function imageFormat(bytes: Uint8Array): ImageFormat | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg'
  }
  if (bytes[0] === 0x89 && strFromU8(bytes.subarray(1, 4)) === 'PNG') {
    return 'png'
  }
  return undefined
}

function markedJpeg(marker: string): Buffer {
  const text = Buffer.from(marker, 'latin1')
  const length = Buffer.alloc(2)
  length.writeUInt16BE(text.length + 2)
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe]), length, text])
  return Buffer.concat([
    TINY_JPEG.subarray(0, 2),
    comment,
    TINY_JPEG.subarray(2)
  ])
}

function markedPng(marker: string): Buffer {
  const typeAndData = Buffer.from(`tEXt${MARKER_KEYWORD}\0${marker}`, 'latin1')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(typeAndData.length - 4)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typeAndData))
  const afterHeader = PNG_SIGNATURE_LENGTH + PNG_IHDR_CHUNK_LENGTH
  return Buffer.concat([
    TINY_PNG.subarray(0, afterHeader),
    length,
    typeAndData,
    crc,
    TINY_PNG.subarray(afterHeader)
  ])
}

function tinyImage(format: ImageFormat, marker: string): Buffer {
  return format === 'jpeg' ? markedJpeg(marker) : markedPng(marker)
}

function resourceStem(name: string): string {
  return basename(name).replace(/\.(?:jpe?g|png)$/, '')
}

/** A frame-snapshot inlines its screenshot as a data URI; only the payload is swapped, so every other byte of the line stays. */
function reduceInlineImages(text: string): string {
  return text.replace(
    DATA_IMAGE_URI,
    (uri, prefix: string, payload: string) => {
      const format = imageFormat(Buffer.from(payload.slice(0, 16), 'base64'))
      if (!format) {
        return uri
      }
      return `${prefix}${tinyImage(format, 'inline').toString('base64')}`
    }
  )
}

function reduceEntries(entries: Entries): Entries {
  const reduced: Entries = {}
  for (const [name, bytes] of Object.entries(entries)) {
    const format = imageFormat(bytes)
    if (format) {
      reduced[name] = tinyImage(format, resourceStem(name))
    } else if (name.endsWith('.trace')) {
      reduced[name] = Buffer.from(reduceInlineImages(strFromU8(bytes)), 'utf8')
    } else {
      reduced[name] = bytes
    }
  }
  return reduced
}

/** Every line of the entries ending in `suffix`, the entries in name order, as a reader merges them. */
function ndjson(entries: Entries, suffix: string): TraceEvent[] {
  return Object.entries(entries)
    .filter(([name]) => name.endsWith(suffix))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([, bytes]) => strFromU8(bytes).split('\n'))
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as TraceEvent)
}

interface Action {
  callId: string
  class: string
  title?: string
  subtitle?: string
  method: string
  stack?: { file?: string }[]
  stepId?: string
  parentId?: string
}

/** First stack frame file per `call@<id>`, from the `.stacks` sidecars a writer may keep stacks in. */
function sidecarFiles(entries: Entries): Map<string, string> {
  const files = new Map<string, string>()
  for (const [name, bytes] of Object.entries(entries)) {
    if (!name.endsWith('.stacks')) {
      continue
    }
    const sidecar = JSON.parse(strFromU8(bytes)) as {
      files?: string[]
      stacks?: [number, [number][]][]
    }
    for (const [id, frames] of sidecar.stacks ?? []) {
      const file = sidecar.files?.[frames[0]?.[0] ?? -1]
      if (file) {
        files.set(`call@${id}`, file)
      }
    }
  }
  return files
}

/** The call site file of an action: its own first stack frame, else its sidecar one. */
function callFile(action: Action, sidecar: Map<string, string>) {
  return action.stack?.[0]?.file ?? sidecar.get(action.callId)
}

/** Each callId's last `before`, as two streams (a runner's and a browser's) may record one action. */
function beforesById(events: TraceEvent[]): Map<string, Action> {
  const byId = new Map<string, Action>()
  for (const event of events) {
    if (event.type === 'before') {
      const action = event as unknown as Action
      byId.set(action.callId, action)
    }
  }
  return byId
}

/** The befores that are rows: not a marker, not a runner step a browser call mirrors, and not a step other befores nest under unless it is an action itself. */
function actionsOf(events: TraceEvent[]): Action[] {
  const byId = beforesById(events)
  const grouping = new Set<string>()
  for (const action of byId.values()) {
    if (action.stepId && action.stepId !== action.callId) {
      grouping.add(action.stepId)
    }
    const parent = action.parentId ? byId.get(action.parentId) : undefined
    const parentIsAction =
      parent !== undefined &&
      parent.class !== 'Tracing' &&
      `${parent.class}.${parent.method}` in REVERSE_ACTION_MAP
    if (action.parentId && !parentIsAction) {
      grouping.add(action.parentId)
    }
  }
  return [...byId.values()].filter(
    (action) => action.class !== 'Tracing' && !grouping.has(action.callId)
  )
}

function describeCommands(
  events: TraceEvent[],
  entries: Entries
): TraceFormatManifest['commands'] {
  const actions = actionsOf(events)
  const sidecar = sidecarFiles(entries)
  const erroredIds = new Set(
    events
      .filter((event) => event.type === 'after' && event.error)
      .map((event) => event.callId)
  )
  const failedIds = new Set(
    events
      .filter(
        (event) => event.type === 'after' && (event.error || event.retriedError)
      )
      .map((event) => event.callId)
  )
  // A browser call that recorded no error of its own fails with the runner step it renders under.
  const failed = (action: Action) =>
    failedIds.has(action.callId) ||
    (action.stepId !== undefined &&
      action.stepId !== action.callId &&
      erroredIds.has(action.stepId))
  const actionIds = new Set(actions.map((action) => action.callId))
  const withSnapshotText = new Set(
    events
      .filter((event) => event.type === 'frame-snapshot')
      .map(
        (event) =>
          event.snapshot as { callId: string; pageId: string; wallTime: number }
      )
      .filter(
        (snap) =>
          actionIds.has(snap.callId) &&
          `resources/${snap.pageId}-${snap.wallTime}-snapshot.txt` in entries
      )
      .map((snap) => snap.callId)
  )
  const byId = beforesById(events)
  const callsPerStep = new Map<string, number>()
  for (const action of byId.values()) {
    if (action.stepId && action.stepId !== action.callId) {
      callsPerStep.set(
        action.stepId,
        (callsPerStep.get(action.stepId) ?? 0) + 1
      )
    }
  }
  // A browser call reads as the runner step it renders under, when that step has a title and wraps it alone.
  const titled = (action: Action) => {
    const step =
      action.stepId && callsPerStep.get(action.stepId) === 1
        ? byId.get(action.stepId)
        : undefined
    const labelled = step?.title ? step : action
    return [labelled.title ?? action.method, labelled.subtitle]
      .filter(Boolean)
      .join(' ')
  }
  return {
    count: actions.length,
    failed: actions.filter(failed).length,
    titles: actions.map(titled).sort(),
    withSnapshotText: withSnapshotText.size,
    withCallSource: actions.filter((action) => callFile(action, sidecar)).length
  }
}

const FRAME_SUFFIXES = ['', '.jpeg', '.png']

/** The entry a frame names, by its full entry name or a resource name, with or without an image extension. */
function frameEntry(ref: string, entries: Entries): string | undefined {
  return [ref, `resources/${ref}`]
    .flatMap((name) => FRAME_SUFFIXES.map((ext) => `${name}${ext}`))
    .find((name) => name in entries)
}

function describeFrames(events: TraceEvent[], entries: Entries): string[] {
  return events
    .filter((event) => event.type === 'screencast-frame')
    .map(
      (event) => event as { sha1?: string; file?: string; timestamp: number }
    )
    .map(({ sha1, file, timestamp }) => ({
      entry: frameEntry(file ?? sha1 ?? '', entries),
      timestamp
    }))
    .filter((frame): frame is { entry: string; timestamp: number } =>
      Boolean(frame.entry)
    )
    .sort((a, b) => a.timestamp - b.timestamp)
    .map(({ entry }) => resourceStem(entry))
}

/** The hashes stored sources are named by: `resources/src@<sha1>.<ext>` or `src/<sha1>.<ext>`. */
function storedSourceHashes(entries: Entries): Set<string> {
  const hashes = new Set<string>()
  for (const name of Object.keys(entries)) {
    const match = /^(?:resources\/src@|src\/)([0-9a-f]{40})(?:\.[^/]*)?$/.exec(
      name
    )
    if (match) {
      hashes.add(match[1]!)
    }
  }
  return hashes
}

function describeSourceFiles(events: TraceEvent[], entries: Entries): string[] {
  const sidecar = sidecarFiles(entries)
  const hashes = storedSourceHashes(entries)
  const files = [...beforesById(events).values()]
    .map((action) => callFile(action, sidecar))
    .filter((file): file is string => typeof file === 'string')
  return [...new Set(files)]
    .filter((file) => hashes.has(createHash('sha1').update(file).digest('hex')))
    .sort()
}

function countInlineScreenshots(entries: Entries): number {
  return Object.entries(entries)
    .filter(([name]) => name.endsWith('.trace'))
    .reduce(
      (count, [, bytes]) =>
        count + (strFromU8(bytes).match(DATA_IMAGE_URI)?.length ?? 0),
      0
    )
}

function describeSnapshotScreenshots(
  events: TraceEvent[],
  entries: Entries
): string[] {
  return (
    events
      .filter((event) => event.type === 'frame-snapshot')
      .flatMap(
        (event) =>
          (
            event.snapshot as {
              resourceOverrides?: { url?: string; sha1?: string }[]
            }
          ).resourceOverrides ?? []
      )
      // Only this writer's overrides name a screenshot; another writer's name page resources.
      .filter((override) =>
        override.url?.startsWith(`${SCREENSHOT_URL_ORIGIN}/`)
      )
      .map((override) => override.sha1)
      .filter(
        (sha1): sha1 is string =>
          typeof sha1 === 'string' && `resources/${sha1}` in entries
      )
      .map((sha1) => `resources/${sha1}`)
  )
}

function describePageResources(
  entries: Entries
): TraceFormatManifest['pageResources'] {
  return ndjson(entries, 'page-resources.ndjson')
    .filter((line) => `resources/${String(line.sha1)}` in entries)
    .map((line) => ({
      url: String(line.url),
      kind: String(line.kind),
      mimeType: String(line.mimeType),
      size: Number(line.size)
    }))
}

function describeOrder(
  events: TraceEvent[],
  entries: Entries
): Pick<TraceFormatManifest, 'order'> {
  if (!('trace.order' in entries)) {
    return {}
  }
  return {
    order: {
      kinds: ndjson(entries, 'trace.order').map((line) => String(line.kind)),
      placedActions: events.filter(
        (event) => event.type === 'before' && event.pageSeq
      ).length
    }
  }
}

interface HarSnapshot {
  request: { url: string }
  response?: { status?: number }
  _inFlight?: boolean
  _source?: string
}

/** The sorted, distinct URLs of the HAR rows that match. */
function requestUrls(
  requests: TraceEvent[],
  matches: (snapshot: HarSnapshot) => boolean
): string[] {
  const snapshots = requests.map((entry) => entry.snapshot as HarSnapshot)
  return [
    ...new Set(
      snapshots.filter(matches).map((snapshot) => snapshot.request.url)
    )
  ].sort()
}

function describe(entries: Entries, source: string): TraceFormatManifest {
  const events = ndjson(entries, '.trace')
  const contexts = events.filter((event) => event.type === 'context-options')
  const context =
    contexts.find(
      (event) => typeof event.browserName === 'string' && event.browserName
    ) ?? contexts[0]
  const requests = ndjson(entries, '.network').filter(
    (entry) => typeof entry.snapshot === 'object' && entry.snapshot
  )
  const mutations = ndjson(entries, '.mutations').filter(
    (entry) => entry.__truncated__ !== true
  )
  return {
    source,
    ...(typeof context?.runner === 'string' ? { runner: context.runner } : {}),
    ...(typeof context?.browserName === 'string'
      ? { browserName: context.browserName }
      : {}),
    commands: describeCommands(events, entries),
    consoleLogs: events.filter(
      (event) =>
        ['console', 'stdout', 'stderr'].includes(event.type ?? '') ||
        (event.type === 'event' && event.method === 'pageError')
    ).length,
    networkRequests: {
      count: requests.length,
      urls: requestUrls(requests, () => true),
      inFlight: requestUrls(
        requests,
        (snapshot) => snapshot._inFlight === true
      ),
      failedInTransport: requestUrls(
        requests,
        (snapshot) =>
          snapshot._inFlight !== true &&
          // A Resource Timing row's status 0 stands for a status the browser does not expose.
          snapshot._source !== NETWORK_CAPTURE_SOURCE.RESOURCE_TIMING &&
          // Other writers store a transport failure's status as HAR's -1.
          snapshot.response !== undefined &&
          (snapshot.response.status ?? 0) <= 0
      ),
      failedByStatus: requestUrls(
        requests,
        (snapshot) => (snapshot.response?.status ?? 0) >= 400
      )
    },
    mutations: {
      count: mutations.length,
      documentAnchors: mutations.filter(
        (entry) => typeof entry.url === 'string'
      ).length
    },
    frames: describeFrames(events, entries),
    sourceFiles: describeSourceFiles(events, entries),
    transcript: 'transcript.md' in entries,
    inlineScreenshots: countInlineScreenshots(entries),
    snapshotScreenshots: describeSnapshotScreenshots(events, entries),
    pageResources: describePageResources(entries),
    ...describeOrder(events, entries)
  }
}

function writeZip(entries: Entries, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile()
    for (const [name, bytes] of Object.entries(entries)) {
      zip.addBuffer(Buffer.from(bytes), name, { mtime: ENTRY_MTIME })
    }
    zip.end()
    const chunks: Buffer[] = []
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => {
      writeFileSync(path, Buffer.concat(chunks))
      resolve()
    })
  })
}

/** The entry as text when it is valid UTF-8, else undefined. */
function utf8Text(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

function sha1Hex(text: string): string {
  return createHash('sha1').update(text).digest('hex')
}

/** Every entry but images with the path prefix `from` replaced by `to`, and each entry named by the hash of a rewritten path renamed to the hash of its new one, which is how a reader finds a stored source. */
export function rewritePaths(
  entries: Entries,
  from: string,
  to: string
): Entries {
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const paths = new RegExp(`${escaped}[^"'\\s\\\\]*`, 'g')
  const hashes = new Map<string, string>()
  const rewritten: Entries = {}
  for (const [name, bytes] of Object.entries(entries)) {
    const text = imageFormat(bytes) ? undefined : utf8Text(bytes)
    if (text === undefined && Buffer.from(bytes).includes(from)) {
      // Decoding and re-encoding a binary entry would corrupt it; leaving it would keep the path in the fixture.
      throw new Error(
        `${name} holds ${from} but is not text: leave it out of the zip or edit it by hand`
      )
    }
    if (!text?.includes(from)) {
      rewritten[name] = bytes
      continue
    }
    for (const path of text.match(paths) ?? []) {
      hashes.set(sha1Hex(path), sha1Hex(`${to}${path.slice(from.length)}`))
    }
    rewritten[name] = Buffer.from(text.split(from).join(to), 'utf8')
  }
  return Object.fromEntries(
    Object.entries(rewritten).map(([name, bytes]) => {
      const hash = /[0-9a-f]{40}/.exec(basename(name))?.[0]
      const renamed = hash && hashes.get(hash)
      return [renamed ? name.replace(hash, renamed) : name, bytes]
    })
  )
}

export { describe as describeFixture }

async function main(): Promise<void> {
  const [sourceZip, name, source, flag, rewrite] = process.argv.slice(2)
  if (!sourceZip || !name || !source || (flag && flag !== '--rewrite')) {
    throw new Error(
      'usage: tsx reduce-fixture.ts <source.zip> <fixture-name> "<where the zip came from>" [--rewrite <from>=<to>]'
    )
  }
  const [from, to] = rewrite?.split('=') ?? []
  if (flag && (!from || to === undefined)) {
    throw new Error('--rewrite takes <from>=<to>')
  }
  const raw = unzipSync(new Uint8Array(readFileSync(sourceZip)))
  const entries = from ? rewritePaths(raw, from, to!) : raw
  const dir = fileURLToPath(new URL('.', import.meta.url))
  const manifest = describe(entries, source)
  await writeZip(reduceEntries(entries), `${dir}${name}.zip`)
  writeFileSync(`${dir}${name}.json`, `${JSON.stringify(manifest, null, 2)}\n`)
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main()
}
