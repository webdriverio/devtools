/**
 * Shared helpers for per-spec trace partitioning.
 *
 * The three adapters (service, nightwatch, selenium) all use the same
 * index-range tracking and spec-name sanitization logic. This module
 * is the single source of truth — adapters import from here.
 */

import path from 'node:path'
import {
  retryKeyOf,
  type ActionSnapshot,
  type CommandLog,
  type ScreencastFrame,
  type TestMetadataMap,
  type TraceFormat,
  type TraceGranularity
} from '@wdio/devtools-shared'
import type { TraceCapturer } from '@wdio/devtools-trace/trace-exporter'
import { writeTraceZip } from '@wdio/devtools-trace/trace-exporter'
import { deterministicUid, isStepUidOf } from './uid.js'
import { trimChar } from './artifact-naming.js'
import { noteWrittenTrace, secretRedactor } from './secret-redaction.js'

// ─── SpecRange ────────────────────────────────────────────────────────────────

/** Index ranges into a SessionCapturer's flat arrays for one trace slice
 *  (a spec file, or a single test under `test` granularity). */
export interface SpecRange {
  specFile: string
  /** Dedupe/identity key: spec path for spec slices; testUid for test slices,
   *  or `${testUid}-retry${n}` so each retried attempt is its own slice. */
  key: string
  /** Present only for test-granularity slices; the base (non-retry) testUid. */
  testUid?: string
  commandStartIdx: number
  consoleStartIdx: number
  networkStartIdx: number
  mutationStartIdx: number
  traceLogStartIdx: number
  /** Index into the capturer's `orderEvents` (`recordOrder`); 0 for a capturer that keeps none. */
  orderStartIdx: number
  /** How many in-flight captures the adapter had recorded when this slice
   *  opened — the same shape as the index fields above, over the capture list
   *  rather than a data array. A flush waits for the captures AFTER this point
   *  and no others: those are its own, while an earlier one belongs to a slice
   *  that has already had its wait. Absent for an adapter that records no
   *  boundaries or awaits its captures inline (the WDIO service), where the
   *  wait is a no-op either way. */
  captureStartIdx?: number
  /** Wall-clock (epoch ms) when the slice opened; bounds what `releaseWrittenSlices` may free. */
  openedAt?: number
  /** Set once the slice's flush has finished, written or not, so the captures before it can be freed. */
  written?: boolean
}

/**
 * The slice range to eager-flush for a just-ended test. When the caller knows
 * the test's uid (e.g. WDIO's `afterTest`), reverse-scan for it — retries push
 * a new range under the same uid, and the next test's boundary may already be
 * recorded, so the last range isn't reliably this test's. When the uid isn't
 * independently known (Nightwatch/Selenium discover it from the range itself),
 * the last recorded range is the just-ended test's. Undefined when there is no
 * range to flush. One helper for what the three adapters each open-coded.
 */
export function findFlushableRange(
  ranges: readonly SpecRange[],
  testUid?: string
): SpecRange | undefined {
  if (testUid !== undefined) {
    for (let i = ranges.length - 1; i >= 0; i--) {
      if (ranges[i]!.testUid === testUid) {
        return ranges[i]
      }
    }
    return undefined
  }
  return ranges[ranges.length - 1]
}

// ─── Spec name sanitization ───────────────────────────────────────────────────

/**
 * Sanitize a spec file path into a directory-safe identifier.
 * Strips directory, extension, and unsafe characters.
 * Falls back to `'unknown-spec'` when the result is empty.
 */
export function sanitizeSpecName(specFile: string): string {
  const cleaned = trimChar(
    specFile
      .replace(/^.*[/\\]/, '')
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_'),
    '_'
  )
  return cleaned || 'unknown-spec'
}

// ─── Spec session ID ──────────────────────────────────────────────────────────

/**
 * Build a collision-safe spec-level session ID from a spec file path and
 * the parent session ID. Includes an 8-char base36 hash of the full spec
 * path so two specs with the same basename in different directories don't
 * collide.
 */
export function buildSpecSessionId(
  specFile: string,
  sessionId: string
): string {
  const base = sanitizeSpecName(specFile)
  const hash = deterministicUid(specFile).split('-').pop()!.slice(0, 8)
  return `${base}-${hash}-${sessionId.slice(0, 8)}`
}

// ─── Test slice session ID ──────────────────────────────────────────────────

/**
 * Build a collision-safe test-level session ID from the slice's spec file, its
 * identity `key` (testUid, or `${testUid}-retry${n}` for retries), and the
 * parent session ID. Hashing the key keeps retries and sibling tests in the
 * same spec from colliding on filename, while the spec basename keeps the name
 * human-readable.
 */
export function buildTestSliceSessionId(
  specFile: string,
  key: string,
  sessionId: string
): string {
  const base = sanitizeSpecName(specFile)
  const hash = deterministicUid(key).split('-').pop()!.slice(0, 8)
  return `${base}-${hash}-${sessionId.slice(0, 8)}`
}

// ─── Test slice output folder ────────────────────────────────────────────────

function shortHash(text: string): string {
  return deterministicUid(text).split('-').pop()!.slice(0, 8)
}

/** Max slug length so a title doesn't blow past filesystem path limits. */
const MAX_SLUG_LENGTH = 60

/** Lowercase, collapse runs of non-alphanumerics to `-`, trim edge dashes,
 *  and cap length (trimming a dash the cut may leave behind). */
function slugify(text: string): string {
  const collapsed = trimChar(
    text.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    '-'
  )
  // Trim again after the length cap in case it sliced mid-dash-run.
  return trimChar(collapsed.slice(0, MAX_SLUG_LENGTH), '-')
}

/** Filename-safe slug for a multiremote instance: slugified name plus a hash of the raw name, so names that slugify alike stay apart. */
export function instanceFileSlug(instanceName: string): string {
  return [slugify(instanceName), shortHash(instanceName)]
    .filter(Boolean)
    .join('-')
}

/**
 * Build the per-test output folder name: `<spec>-<title>-<browser>[-<instance>-<instanceHash>]-<hash>[-retryN]`.
 * The spec basename is sanitized via {@link sanitizeSpecName}; title, browser
 * and instance are slugified. The instance hash is of the raw name, so names
 * that slugify alike stay apart. An empty title falls back to a short hash of `key`, and a
 * `${uid}-retry${n}` key appends a `-retry<N>` suffix so retries don't collide.
 */
export function buildTestSliceFolder(
  specFile: string,
  testTitle: string | undefined,
  browser: string | undefined,
  key: string,
  instanceName?: string
): string {
  const specBase = sanitizeSpecName(path.basename(specFile))
  // A short hash of the slice key disambiguates two tests that share a title
  // (Scenario Outline examples with a placeholder-free name, or duplicate `it`
  // titles) — without it their folders collide and one trace overwrites the
  // other. Mirrors buildTestSliceSessionId, which hashes the key for the id.
  const keyHash = shortHash(key)
  const titleSlug = slugify(testTitle ?? '') || keyHash
  const browserSlug = slugify(browser ?? '') || 'browser'
  const instanceSlug = instanceName ? `-${instanceFileSlug(instanceName)}` : ''
  const retryMatch = key.match(/-retry(\d+)$/)
  const retrySuffix = retryMatch ? `-retry${retryMatch[1]}` : ''
  return `${specBase}-${titleSlug}-${browserSlug}${instanceSlug}-${keyHash}${retrySuffix}`
}

// ─── TraceCapturer slice ─────────────────────────────────────────────────────

/**
 * Build a TraceCapturer that contains only the data for one spec file,
 * sliced from the parent capturer's flat arrays using index ranges.
 * The returned `sources` is a shallow clone so mutations to the parent's
 * source map after this call don't affect the spec-level capturer.
 */
export function buildSpecCapturer(
  capturer: TraceCapturer,
  range: SpecRange,
  nextRange?: SpecRange
): TraceCapturer {
  const end = nextRange
    ? {
        commands: nextRange.commandStartIdx,
        console: nextRange.consoleStartIdx,
        network: nextRange.networkStartIdx,
        mutations: nextRange.mutationStartIdx,
        traceLogs: nextRange.traceLogStartIdx,
        order: nextRange.orderStartIdx
      }
    : undefined

  return {
    mutations: capturer.mutations.slice(range.mutationStartIdx, end?.mutations),
    traceLogs: capturer.traceLogs.slice(range.traceLogStartIdx, end?.traceLogs),
    consoleLogs: capturer.consoleLogs.slice(
      range.consoleStartIdx,
      end?.console
    ),
    networkRequests: capturer.networkRequests.slice(
      range.networkStartIdx,
      end?.network
    ),
    commandsLog: capturer.commandsLog.slice(
      range.commandStartIdx,
      end?.commands
    ),
    ...(capturer.orderEvents
      ? {
          orderEvents: capturer.orderEvents.slice(
            range.orderStartIdx,
            end?.order
          )
        }
      : {}),
    sources: new Map(capturer.sources),
    metadata: capturer.metadata,
    startWallTime: capturer.startWallTime,
    // The whole run's: the writer keeps what this slice's documents used.
    pageResources: capturer.pageResources,
    resourceReReads: capturer.resourceReReads
  }
}

// ─── Test metadata filtering ──────────────────────────────────────────────────

/**
 * Filter a full `testUid → metadata` map to only include entries whose
 * `specFile` matches the given value. Used when flushing a per-spec trace
 * to attach only that spec's test titles as tracingGroup names.
 */
export function filterTestMetadataBySpec(
  allMetadata: TestMetadataMap,
  specFile: string
): TestMetadataMap {
  const filtered: TestMetadataMap = new Map()
  for (const [uid, meta] of allMetadata) {
    if (meta.specFile === specFile) {
      filtered.set(uid, meta)
    }
  }
  return filtered
}

/**
 * Filter a full `testUid → metadata` map down to a single test's entry and its
 * step entries. The per-test analog of {@link filterTestMetadataBySpec}. The
 * steps have to come along: `buildGroupPath` names each step group from this
 * map and falls back to the raw uid when the entry is missing, so dropping them
 * renders a scenario's steps as `stable-…:step:1` instead of their Gherkin text.
 */
export function filterTestMetadataByUid(
  allMetadata: TestMetadataMap,
  testUid: string
): TestMetadataMap {
  const filtered: TestMetadataMap = new Map()
  const entry = allMetadata.get(testUid)
  if (entry) {
    filtered.set(testUid, entry)
  }
  for (const [uid, meta] of allMetadata) {
    if (isStepUidOf(uid, testUid)) {
      filtered.set(uid, meta)
    }
  }
  return filtered
}

// ─── Spec boundary recording ──────────────────────────────────────────────────

/**
 * Minimal context needed by `recordSliceBoundary` to detect spec-file / test
 * transitions and capture array index ranges. `flushedSpecs` holds already-
 * flushed slice keys (spec paths or test keys), shared with the finalizer.
 */
export interface SpecBoundaryContext {
  specRanges: SpecRange[]
  flushedSpecs: Set<string>
  capturer: {
    commandsLog: ArrayLike<unknown>
    consoleLogs: ArrayLike<unknown>
    networkRequests: ArrayLike<unknown>
    mutations: ArrayLike<unknown>
    traceLogs: ArrayLike<unknown>
    orderEvents?: ArrayLike<unknown>
  }
  /** The adapter's live in-flight capture list, stamped onto each range as
   *  `captureStartIdx`. Live by reference: it grows as the run does. */
  pendingCaptures?: ArrayLike<unknown>
  /** Attempt number the first recorded attempt of a test is keyed by; see `TestAttemptTracker.startNumberingAt`. */
  attemptBase?: number
}

/** Push a new slice range and return the previous (unflushed) range to flush.
 *  `suppressSameKey` skips recording when the incoming key matches the last
 *  range's — used for spec granularity so consecutive tests in one file share
 *  a slice; test granularity records every attempt (retries included). */
function pushSliceRange(
  ctx: SpecBoundaryContext,
  specFile: string,
  key: string,
  testUid: string | undefined,
  suppressSameKey: boolean
): SpecRange | null {
  const lastRange = ctx.specRanges[ctx.specRanges.length - 1]
  if (suppressSameKey && lastRange && lastRange.key === key) {
    return null
  }
  const prevRange =
    lastRange && !ctx.flushedSpecs.has(lastRange.key) ? lastRange : null

  ctx.specRanges.push({
    specFile,
    key,
    testUid,
    commandStartIdx: ctx.capturer.commandsLog.length,
    consoleStartIdx: ctx.capturer.consoleLogs.length,
    networkStartIdx: ctx.capturer.networkRequests.length,
    mutationStartIdx: ctx.capturer.mutations.length,
    traceLogStartIdx: ctx.capturer.traceLogs.length,
    orderStartIdx: ctx.capturer.orderEvents?.length ?? 0,
    captureStartIdx: ctx.pendingCaptures?.length ?? 0,
    openedAt: Date.now()
  })

  return prevRange
}

/**
 * Record a trace-slice boundary. For `spec` granularity, a new slice starts
 * when the spec file changes (existing behavior). For `test` granularity, a
 * new slice starts on every recorded test — including retries: a repeated
 * `testUid` is keyed `${testUid}-retry${n}` so each attempt is its own slice.
 * Returns the previous, not-yet-flushed range so the caller can flush it, or
 * `null` when nothing needs flushing (same spec, missing testUid, or a
 * non-sliced granularity).
 */
export function recordSliceBoundary(
  ctx: SpecBoundaryContext,
  granularity: TraceGranularity | undefined,
  specFile: string,
  testUid?: string
): SpecRange | null {
  if (granularity === 'spec') {
    return pushSliceRange(ctx, specFile, specFile, undefined, true)
  }
  if (granularity === 'test' && testUid !== undefined) {
    const priorAttempts = ctx.specRanges.filter(
      (r) => r.testUid === testUid
    ).length
    return pushSliceRange(
      ctx,
      specFile,
      retryKeyOf(testUid, (ctx.attemptBase ?? 0) + priorAttempts),
      testUid,
      false
    )
  }
  return null
}

/**
 * Record a spec-file boundary. Thin back-compat wrapper over
 * {@link recordSliceBoundary}; behavior is unchanged for `spec` granularity
 * and returns `null` for every other granularity.
 */
export function recordSpecBoundary(
  ctx: SpecBoundaryContext,
  specFile: string,
  traceGranularity: TraceGranularity | undefined
): SpecRange | null {
  return recordSliceBoundary(ctx, traceGranularity, specFile)
}

// ─── Spec trace I/O ────────────────────────────────────────────────────────────

/**
 * Pre-resolved inputs for `writeSpecTrace`. The caller gathers
 * adapter-specific state (session ID, output directory, test metadata …)
 * and passes it in; this function does the framework-agnostic slicing,
 * session-ID derivation, filtering, and disk I/O.
 */
export interface WriteSpecTraceInput {
  range: SpecRange
  nextRange?: SpecRange
  /** Shape-compatible with `buildSpecCapturer`'s first parameter. */
  capturer: Parameters<typeof buildSpecCapturer>[0]
  actionSnapshots: ActionSnapshot[]
  /** Full session frame buffer; windowed to this slice's wall-clock span. */
  screencastFrames?: readonly ScreencastFrame[]
  sessionId: string
  /** A multiremote instance's name; keeps two instances of one browser in separate test slice folders. */
  instanceName?: string
  outputDir: string
  format?: TraceFormat
  /** Full test-metadata map (all specs); filtered to `range.specFile` internally. */
  testMetadata: TestMetadataMap
  capabilities?: unknown
}

/** Timestamped items inside a slice's wall-clock window `[start, end)`. An
 *  undefined `start` (a slice with nothing to anchor on) yields nothing; an
 *  undefined `end` (the last slice) is open-ended, so a trailing assertion-wait
 *  stays with its test. Used for both action snapshots and screencast frames so
 *  they partition on the same reliable boundary as the sliced commands. */
function sliceByWindow<T extends { timestamp: number }>(
  items: readonly T[],
  start: number | undefined,
  end: number | undefined
): T[] {
  if (start === undefined) {
    return []
  }
  return items.filter(
    (i) => i.timestamp >= start && (end === undefined || i.timestamp < end)
  )
}

/** Slice the parent capturer/snapshots for one range and write the artifact
 *  under `sliceSessionId` with the pre-filtered `testMetadata`. Shared by the
 *  spec and test write paths so both slice identically. `overrides` lets the
 *  test path redirect into a named folder with a fixed `trace` file stem. */
async function writeSliceTrace(
  input: WriteSpecTraceInput,
  sliceSessionId: string,
  testMetadata: TestMetadataMap,
  overrides: { outputDir?: string; fileStem?: string } = {}
): Promise<string> {
  const sliceCapturer = buildSpecCapturer(
    input.capturer,
    input.range,
    input.nextRange
  )

  // Anchor the slice on its own commands, which buildSpecCapturer index-slices
  // reliably — parent-array index lookups desync under reloadSession and would
  // sweep an earlier test's snapshots/frames in. Snapshots and frames are then
  // windowed by that wall-clock span, and the slice is rebased to its own start
  // (start === wallTime) so a per-test trace begins at 0, not the session
  // offset. `windowEnd` is the next slice's start; open for the last. Anchor on
  // the command's `startTime` (invocation), not `timestamp` (completion), so the
  // frames captured *during* the first action — e.g. the page load of an opening
  // `url()` — fall inside this slice rather than being dropped or bleeding into
  // the previous one.
  const commandStart = (c: CommandLog | undefined): number | undefined =>
    c ? (c.startTime ?? c.timestamp) : undefined
  // A command-less slice (assertion-only test) has no command to anchor on; fall
  // back to the earliest of its own index-sliced console/network timestamps so
  // its snapshots/frames still window+rebase rather than drop to the session
  // offset. Empty of both keeps today's undefined → no-window behavior.
  // Both are epoch ms (Date.now), matching the command anchor and the frame/
  // snapshot clock — NOT NetworkRequest.startTime, which is performance.now
  // (relative ms) and would anchor the window ~54,000 years off.
  const fallbackStart = (): number | undefined => {
    const times = [
      ...sliceCapturer.consoleLogs.map((c) => c.timestamp),
      ...sliceCapturer.networkRequests.map((n) => n.timestamp)
    ]
    return times.length ? Math.min(...times) : undefined
  }
  const windowStart =
    commandStart(sliceCapturer.commandsLog[0]) ?? fallbackStart()
  const windowEnd = input.nextRange
    ? commandStart(input.capturer.commandsLog[input.nextRange.commandStartIdx])
    : undefined

  const sliceSnapshots = sliceByWindow(
    input.actionSnapshots,
    windowStart,
    windowEnd
  )
  const sliceFrames = input.screencastFrames
    ? sliceByWindow(input.screencastFrames, windowStart, windowEnd)
    : undefined

  if (windowStart !== undefined) {
    sliceCapturer.startWallTime = windowStart
  }

  const written = await writeTraceZip(sliceCapturer, {
    outputDir: overrides.outputDir ?? input.outputDir,
    sessionId: sliceSessionId,
    fileStem: overrides.fileStem,
    capabilities: input.capabilities,
    actionSnapshots: sliceSnapshots.length > 0 ? sliceSnapshots : undefined,
    screencastFrames: sliceFrames?.length ? sliceFrames : undefined,
    format: input.format,
    testMetadata,
    redactor: secretRedactor()
  })
  noteWrittenTrace(written)
  return written
}

/**
 * Write a standalone trace artifact (zip or ndjson-directory) for a single
 * spec file. This is the shared I/O path — all three adapters delegate to it
 * from their own `flushSpecTrace` wrappers.
 */
export async function writeSpecTrace(
  input: WriteSpecTraceInput
): Promise<string> {
  return writeSliceTrace(
    input,
    buildSpecSessionId(input.range.specFile, input.sessionId),
    filterTestMetadataBySpec(input.testMetadata, input.range.specFile)
  )
}

/**
 * Write a standalone trace artifact for a single test slice into its own
 * folder: `<outputDir>/<specBasename>-<titleSlug>-<browserSlug>[-<instance>-<instanceHash>]-<keyHash>[-retryN]/trace.zip`.
 * Reuses {@link WriteSpecTraceInput}; the folder is the slice's external
 * identity (title/browser/retry), while {@link buildTestSliceSessionId} names
 * the sessionId embedded inside the archive.
 */
export async function writeTestSliceTrace(
  input: WriteSpecTraceInput
): Promise<string> {
  const testUid = input.range.testUid ?? input.range.key
  const title = input.testMetadata.get(testUid)?.title
  // capabilities is framework-typed unknown; read only browserName here.
  const browserName = (
    input.capabilities as { browserName?: string } | undefined
  )?.browserName
  const folder = buildTestSliceFolder(
    input.range.specFile,
    title,
    browserName,
    input.range.key,
    input.instanceName
  )
  return writeSliceTrace(
    input,
    buildTestSliceSessionId(
      input.range.specFile,
      input.range.key,
      input.sessionId
    ),
    filterTestMetadataByUid(input.testMetadata, testUid),
    { outputDir: path.join(input.outputDir, folder), fileStem: 'trace' }
  )
}
