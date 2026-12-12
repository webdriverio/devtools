import logger from '@wdio/logger'
import {
  attachTraceArtifact,
  captureAndAttachScreenshot,
  lastRenderedScreenshot,
  type TestAttemptTracker,
  type TraceArtifact
} from '@wdio/devtools-core'
import type { ActionSnapshot, TestMetadataMap } from '@wdio/devtools-shared'

import { getAllureSink } from './allure.js'
import type { ScreencastLifecycle } from './screencast-lifecycle.js'
import type { TraceSliceTracker } from './trace-slices.js'
import type { ServiceOptions } from './types.js'

const log = logger('@wdio/devtools-service')

export interface TestArtifactSources {
  options: ServiceOptions
  snapshots: ActionSnapshot[]
  testStartWallTime: number
  sessionId: string | undefined
  outputDir: string
  testMetadata: TestMetadataMap
  attemptTracker: TestAttemptTracker
  onArtifact: (artifact: TraceArtifact) => void
  slices: TraceSliceTracker
  screencast: ScreencastLifecycle
}

/** At test end, while the per-test hook is still open: eager-flush this test's
 *  slice (so it captures the final snapshot + stamped outcome) and attach the
 *  retained trace to Allure, then capture the per-test screenshot per policy
 *  and attach it too. Each part no-ops when its feature is off. */
export async function emitTestArtifacts(
  src: TestArtifactSources,
  uid: string | undefined,
  failed: boolean
): Promise<void> {
  const attach = await getAllureSink()
  const onLog = (level: 'info' | 'warn', msg: string) => log[level](msg)
  if (uid) {
    const artifact = await src.slices.flushTest(uid)
    if (artifact) {
      await attachTraceArtifact(artifact, attach, onLog)
    }
  }
  // Authoritative attempt for this test (stamped into metadata by the
  // service's outcome stamp, which ran just before this). Scopes retention + the video
  // filename to this attempt so retries don't overwrite each other.
  const attempt = uid ? src.testMetadata.get(uid)?.attempt : undefined
  await captureAndAttachScreenshot({
    mode: src.options.mode,
    granularity: src.options.traceGranularity,
    policy: src.options.screenshot,
    failed,
    screenshotBase64: lastRenderedScreenshot(
      src.snapshots,
      src.testStartWallTime
    ),
    sessionId: src.sessionId,
    outputDir: src.outputDir,
    testUid: uid,
    attempt,
    attach,
    onArtifact: src.onArtifact
  })
  await src.screencast.attachTestVideo({
    testUid: uid,
    attempt,
    outcomes: uid ? src.attemptTracker.forTest(uid, attempt) : [],
    attach
  })
}
