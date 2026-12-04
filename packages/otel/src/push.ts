import { readFileSync, realpathSync } from 'node:fs'
import { createTelemetry } from './providers.js'
import { pushSummary } from './push-summary.js'
import { staleSpanWarning } from './stale-span.js'
import { planPush, type ManifestInput } from './to-telemetry.js'

export interface PushManifestsOptions {
  manifests: ManifestInput[]
  artifactBaseUrl?: string
  traceZips?: boolean
  consoleMessages?: boolean
  ignoreParentSampling?: boolean
  runId?: string
  dryRun?: boolean
  env: NodeJS.ProcessEnv
  warn: (message: string) => void
}

export interface PushResult {
  exitCode: 0 | 1
  summary: string
  unreadable: string[]
}

export async function pushManifests({
  manifests,
  artifactBaseUrl,
  traceZips = false,
  consoleMessages = false,
  ignoreParentSampling = false,
  runId,
  dryRun = false,
  env,
  warn
}: PushManifestsOptions): Promise<PushResult> {
  const plan = planPush({
    manifests,
    runId,
    artifactBaseUrl,
    traceZips,
    ignoreParentSampling,
    consoleMessages,
    loadZip: (zipPath) => readFileSync(zipPath),
    realpath: (target) => realpathSync(target),
    warn
  })
  const telemetry = createTelemetry({ dryRun, ignoreParentSampling, env })
  try {
    const tests = await plan.emit(telemetry)
    const summary = pushSummary(tests, plan)
    const stale = staleSpanWarning(telemetry.oldestEndMs(), Date.now)
    if (stale) {
      warn(stale)
    }
    const unreadable = plan.unreadable()
    if (unreadable.length > 0) {
      warn(
        `${unreadable.length} requested trace zip(s) could not be read, so their actions are missing:\n${unreadable.map((zip) => `  - ${zip}`).join('\n')}`
      )
      return { exitCode: 1, summary, unreadable }
    }
    return { exitCode: 0, summary, unreadable }
  } finally {
    await telemetry.shutdown()
  }
}
