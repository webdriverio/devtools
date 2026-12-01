import fs from 'node:fs/promises'
import path from 'node:path'
import type { ServiceOptions } from './types.js'

export const OTEL_SPECIFIER = '@wdio/opentelemetry'
const OTEL_PUSH_TIMEOUT_MS = 30_000
const MAX_TIMER_MS = 2_147_483_647
const MANIFEST_FILE = /^devtools-artifacts-.+\.json$/
const MISSING_PACKAGE_CODES = ['ERR_MODULE_NOT_FOUND', 'MODULE_NOT_FOUND']
const TIMED_OUT = Symbol('timed out')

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
  warn: (message: string) => void
}

interface PushResult {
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
    const files = await listRunManifestFiles(dir, startedAtMs)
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
    const manifests = selectRunManifests(read.loaded, runId)
    if (manifests.length === 0) {
      logNothingToPush(log, read.loaded.length, read.skipped?.length ?? 0)
      return
    }

    await pushWithinTimeout(otel, manifests, options, log)
  } catch (err) {
    log.warn(`OpenTelemetry push failed: ${(err as Error).message}`)
  }
}

async function pushWithinTimeout(
  otel: OtelModule,
  manifests: ManifestEntry[],
  options: NonNullable<ServiceOptions['otel']>,
  log: RunLog
): Promise<void> {
  const timeoutMs = resolvePushTimeoutMs(options.pushTimeoutMs, log)
  const result = await withTimeout(
    otel.pushManifests({
      manifests,
      artifactBaseUrl: options.artifactBaseUrl,
      traceZips: options.traceZips,
      warn: log.warn
    }),
    timeoutMs
  )
  if (result === TIMED_OUT) {
    log.warn(
      `OpenTelemetry push timed out after ${timeoutMs} ms; it may be partial or incomplete`
    )
    return
  }
  log.info(result.summary)
  if (result.unreadable.length > 0) {
    log.warn(
      `OpenTelemetry push incomplete; unreadable zips: ${result.unreadable.join(', ') || 'none'}`
    )
  }
}

function resolvePushTimeoutMs(
  pushTimeoutMs: number | undefined,
  log: RunLog
): number {
  if (pushTimeoutMs === undefined) {
    return OTEL_PUSH_TIMEOUT_MS
  }
  if (
    Number.isFinite(pushTimeoutMs) &&
    pushTimeoutMs > 0 &&
    pushTimeoutMs <= MAX_TIMER_MS
  ) {
    return pushTimeoutMs
  }
  log.warn(
    `OpenTelemetry pushTimeoutMs ${pushTimeoutMs} is invalid; using ${OTEL_PUSH_TIMEOUT_MS} ms`
  )
  return OTEL_PUSH_TIMEOUT_MS
}

async function listRunManifestFiles(
  dir: string,
  startedAtMs: number
): Promise<string[]> {
  const names = await fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') {
      return []
    }
    throw err
  })
  const candidates = names
    .filter((name) => MANIFEST_FILE.test(name))
    .map((name) => path.join(dir, name))
  const stats = await Promise.all(candidates.map(statIfPresent))
  return candidates.filter((_, i) => {
    const mtimeMs = stats[i]?.mtimeMs
    return mtimeMs !== undefined && mtimeMs >= startedAtMs
  })
}

async function statIfPresent(
  file: string
): Promise<{ mtimeMs: number } | undefined> {
  return fs.stat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') {
      return undefined
    }
    throw err
  })
}

async function loadOtelModule(
  load: () => Promise<unknown>,
  log: RunLog
): Promise<OtelModule | undefined> {
  let loaded: unknown
  try {
    loaded = await load()
  } catch (err) {
    const error = err as NodeJS.ErrnoException
    if (
      MISSING_PACKAGE_CODES.includes(error.code ?? '') &&
      error.message.includes(`'${OTEL_SPECIFIER}'`)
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
  runId: string
): ManifestEntry[] {
  return loaded.filter((entry) => entry.manifest.runId === runId)
}

// Stops waiting after ms; the push keeps running, bounded by the exporter's own timeout.
async function withTimeout<T>(
  work: Promise<T>,
  ms: number
): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms)
  })
  try {
    return await Promise.race([work, expired])
  } finally {
    clearTimeout(timer)
  }
}
