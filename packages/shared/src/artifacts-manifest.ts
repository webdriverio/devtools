import type { ParentTraceContext } from './trace-context.js'
import type { TestMetadataEntry, TestStatus, TraceFormat } from './types.js'

const ARTIFACTS_MANIFEST_PREFIX = 'devtools-artifacts-'
const ARTIFACTS_MANIFEST_SUFFIX = '.json'

/** Deterministic manifest filename for a session (used by writers and readers). */
export function artifactsManifestFilename(sessionId: string): string {
  return `${ARTIFACTS_MANIFEST_PREFIX}${sessionId}${ARTIFACTS_MANIFEST_SUFFIX}`
}

/** Whether a file name is one `artifactsManifestFilename` writes, so a reader can find manifests in a folder. */
export function isArtifactsManifestFilename(name: string): boolean {
  return (
    name.startsWith(ARTIFACTS_MANIFEST_PREFIX) &&
    name.endsWith(ARTIFACTS_MANIFEST_SUFFIX) &&
    name.length >
      ARTIFACTS_MANIFEST_PREFIX.length + ARTIFACTS_MANIFEST_SUFFIX.length
  )
}

/** The retry key of attempt `attempt` of `uid`; attempt 0 keeps the bare uid. */
export function retryKeyOf(uid: string, attempt: number): string {
  return attempt > 0 ? `${uid}-retry${attempt}` : uid
}

/** Between a test's uid and the index of one of its steps, in the step's own uid. */
export const STEP_UID_SEPARATOR = ':step:'

/** The uid of the test a step's uid names. Splits on the last separator, so a nested key resolves one level up. */
export function stepOwnerUid(uid: string): string | undefined {
  const at = uid.lastIndexOf(STEP_UID_SEPARATOR)
  if (at < 0) {
    return undefined
  }
  const index = uid.slice(at + STEP_UID_SEPARATOR.length)
  return /^\d+$/.test(index) ? uid.slice(0, at) : undefined
}

/** One artifact produced (or, when `retained` is false, decided-against) by a
 *  trace-mode run — a trace slice, a screencast video, or a per-test screenshot. */
export interface TraceArtifact {
  kind: 'trace' | 'video' | 'screenshot'
  /** Relative to the manifest's directory, `/`-separated. */
  path: string
  scope: 'session' | 'spec' | 'test'
  /** specFile for spec scope; testUid for test scope, `${testUid}-retry${n}` for retry n. */
  key?: string
  testUids: string[]
  /** false = decided-not-to-write (reported, not written). Always true today. */
  retained: boolean
}

/** One attempt of a test, with the trace context minted when it started. */
export interface TestAttemptRecord {
  attempt: number
  state?: TestStatus
  startTime: number
  endTime?: number
  traceId: string
  spanId: string
  /** Set on the attempt that decided the test's outcome; absent in manifests that predate it. */
  final?: boolean
  error?: string
}

/** One test's outcome as recorded at export time. Field types track
 *  TestMetadataEntry; adds the keying uid, drops trace-only ancestry. */
export interface ArtifactManifestTest extends Pick<
  TestMetadataEntry,
  | 'title'
  | 'specFile'
  | 'state'
  | 'attempt'
  | 'startTime'
  | 'endTime'
  | 'durationMs'
  | 'error'
> {
  uid: string
  attempts?: TestAttemptRecord[]
}

// Adding an optional field needs no bump; only removing or redefining a field bumps this, and readers keep accepting MIN..current.
// MIN rises only when support for an old version is dropped.
export const ARTIFACTS_MANIFEST_VERSION = 2
export const MIN_ARTIFACTS_MANIFEST_VERSION = 2

export interface ArtifactsManifest {
  manifestVersion: number
  sessionId: string
  format: TraceFormat
  artifacts: TraceArtifact[]
  tests: ArtifactManifestTest[]
  runId?: string
  /** Trace context inherited from a `TRACEPARENT` set by the CI job that launched the run. */
  parent?: ParentTraceContext
  browserName?: string
  browserVersion?: string
  platformName?: string
}
