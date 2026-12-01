import fs from 'node:fs/promises'
import path from 'node:path'
import type { ServiceOptions } from './types.js'

export const OTEL_SPECIFIER = '@wdio/opentelemetry'
const OTEL_PUSH_TIMEOUT_MS = 30_000
const MANIFEST_FILE = /^devtools-artifacts-.+\.json$/
const MISSING_PACKAGE_CODES = ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND']

// Structural copies: the optional peer must never be a build-time type dependency (see allure.ts).
interface ManifestEntry {
  file: string
  manifest: { runId?: string }
  mtimeMs: number
}

interface PushRequest {
  manifests: ManifestEntry[]
  artifactBaseUrl?: string
  traceZips?: boolean
  env: NodeJS.ProcessEnv
  warn: (message: string) => void
}

interface PushResult {
  exitCode: number
  summary: string
  unreadable: string[]
}

interface OtelModule {
  loadManifests(files: string[]): {
    loaded: ManifestEntry[]
    problems: string[]
    // An older @wdio/opentelemetry returns no skipped.
    skipped?: string[]
  }
  pushManifests(request: PushRequest): Promise<PushResult>
}

interface RunLog {
  info(message: string): void
  warn(message: string): void
}

function logNothingToPush(log: RunLog, loaded: number, newer: number): void {
  if (loaded === 0 && newer > 0) {
    log.warn(
      `nothing pushed; ${newer} manifest(s) are newer than this @wdio/opentelemetry`
    )
    return
  }
  log.info('OpenTelemetry: no manifests belong to this run, nothing to push')
}

export interface PushRunManifestsInput {
  dir: string
  runId: string
  startedAtMs: number
  options: NonNullable<ServiceOptions['otel']>
  load: () => Promise<unknown>
  log: RunLog
}

export async function pushRunManifests({
  dir,
  runId,
  startedAtMs,
  options,
  load,
  log
}: PushRunManifestsInput): Promise<void> {
  try {
    const files = await listManifestFiles(dir)
    if (files.length === 0) {
      log.info(
        'OpenTelemetry: no artifacts manifests in this run, nothing to push'
      )
      return
    }

    const otel = await loadOtelModule(load, log)
    if (!otel) {
      return
    }
    const read = otel.loadManifests(files)
    read.problems.forEach((problem) => log.warn(problem))
    read.skipped?.forEach((message) => log.warn(message))
    const manifests = selectRunManifests(read.loaded, runId, startedAtMs)
    if (manifests.length === 0) {
      logNothingToPush(log, read.loaded.length, read.skipped?.length ?? 0)
      return
    }

    const result = await withTimeout(
      otel.pushManifests({
        manifests,
        artifactBaseUrl: options.artifactBaseUrl,
        traceZips: options.traceZips,
        env: process.env,
        warn: log.warn
      }),
      OTEL_PUSH_TIMEOUT_MS
    )
    log.info(result.summary)
    if (result.exitCode !== 0) {
      log.warn(
        `OpenTelemetry push incomplete; unreadable zips: ${result.unreadable.join(', ') || 'none'}`
      )
    }
  } catch (err) {
    log.warn(`OpenTelemetry push failed: ${(err as Error).message}`)
  }
}

async function listManifestFiles(dir: string): Promise<string[]> {
  const names = await fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') {
      return []
    }
    throw err
  })
  return names
    .filter((name) => MANIFEST_FILE.test(name))
    .map((name) => path.join(dir, name))
}

async function loadOtelModule(
  load: () => Promise<unknown>,
  log: RunLog
): Promise<OtelModule | undefined> {
  let loaded: unknown
  try {
    loaded = await load()
  } catch (err) {
    if (
      MISSING_PACKAGE_CODES.includes((err as NodeJS.ErrnoException).code ?? '')
    ) {
      log.warn(
        'otel is set but @wdio/opentelemetry is not installed: npm i -D @wdio/opentelemetry'
      )
      return undefined
    }
    throw err
  }
  const candidate = ((loaded as { default?: unknown }).default ??
    loaded) as Partial<OtelModule>
  if (
    typeof candidate.loadManifests !== 'function' ||
    typeof candidate.pushManifests !== 'function'
  ) {
    log.warn(
      '@wdio/opentelemetry does not export loadManifests and pushManifests; skipping the push'
    )
    return undefined
  }
  return candidate as OtelModule
}

function selectRunManifests(
  loaded: ManifestEntry[],
  runId: string,
  startedAtMs: number
): ManifestEntry[] {
  return loaded.filter(
    (entry) => entry.manifest.runId === runId && entry.mtimeMs >= startedAtMs
  )
}

// Stops waiting after ms; the push keeps running, bounded by the exporter's own timeout.
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
  })
  try {
    return await Promise.race([work, expired])
  } finally {
    clearTimeout(timer)
  }
}
