import {
  AlwaysOnSampler,
  ConsoleSpanExporter,
  ParentBasedSampler,
  SimpleSpanProcessor,
  TracerProvider,
  type ReadableSpan,
  type SpanExporter,
  type SpanProcessor
} from '@opentelemetry/sdk-trace'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import {
  detectResources,
  resourceAttributesEnvDetector,
  serviceNameEnvDetector,
  resourceFromAttributes,
  type Resource
} from '@opentelemetry/resources'
import { TraceFlags, type Tracer } from '@opentelemetry/api'
import { ciResourceAttributes } from './ci.js'
import { PinnedIdGenerator } from './span-ids.js'

const SCOPE_NAME = '@wdio/opentelemetry'
const DEFAULT_SERVICE_NAME = 'devtools-tests'
const EXPORT_SUCCESS_CODE = 0
// The collector refuses more than a handful of concurrent exports, so the batches go out one after another.
const EXPORT_BATCH_SPANS = 512
const DEFAULT_EXPORT_TIMEOUT_MS = 10_000
const EXPORT_TIMEOUT_ENV_VARS = [
  'OTEL_EXPORTER_OTLP_TRACES_TIMEOUT',
  'OTEL_EXPORTER_OTLP_TIMEOUT'
] as const
const TLS_ENV_VARS = [
  'OTEL_EXPORTER_OTLP_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_TRACES_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_TRACES_CLIENT_CERTIFICATE',
  'OTEL_EXPORTER_OTLP_CLIENT_KEY',
  'OTEL_EXPORTER_OTLP_TRACES_CLIENT_KEY'
] as const

// Events are capped per kind before they are added; the SDK's own limit of 128 per span would drop the oldest of a
// root's up to 200, so a test's first console errors vanished behind its failed requests.
export const SPAN_LIMITS = { eventCountLimit: Number.POSITIVE_INFINITY }

type TraceExporterConfig = ConstructorParameters<typeof OTLPTraceExporter>[0]

// Works around open-telemetry/opentelemetry-js#7243: the exporter does not bound the TCP connect by its timeout.
// Drop once the exporter bounds the connect. Skipped under TLS env, because httpAgentOptions replaces the agent that
// the exporter builds from those files.
export function traceExporterConfig(
  env: Record<string, string | undefined>
): TraceExporterConfig {
  if (TLS_ENV_VARS.some((name) => env[name]?.trim())) {
    return undefined
  }
  return {
    httpAgentOptions: { keepAlive: true, timeout: exportTimeoutMs(env) }
  }
}

function exportTimeoutMs(env: Record<string, string | undefined>): number {
  for (const name of EXPORT_TIMEOUT_ENV_VARS) {
    const ms = Number(env[name])
    if (Number.isFinite(ms) && ms > 0) {
      return ms
    }
  }
  return DEFAULT_EXPORT_TIMEOUT_MS
}

export interface ExportCount {
  readonly pending: number
  readonly exported: number
  /** End of the oldest sampled span ended so far, in epoch milliseconds. */
  readonly oldestEndMs: number | undefined
}

const NANOS_PER_MS = 1e6

/** Holds ended spans until `forceFlush`, then exports them one batch at a time; a failed batch stays pending. */
export class SteppedExport implements SpanProcessor, ExportCount {
  #pending: ReadableSpan[] = []
  #exported = 0
  #oldestEndMs: number | undefined

  constructor(private readonly exporter: SpanExporter) {}

  get pending(): number {
    return this.#pending.length
  }

  get exported(): number {
    return this.#exported
  }

  get oldestEndMs(): number | undefined {
    return this.#oldestEndMs
  }

  onStart(): void {}

  onEnd(span: ReadableSpan): void {
    if ((span.spanContext().traceFlags & TraceFlags.SAMPLED) === 0) {
      return
    }
    const endMs = span.endTime[0] * 1000 + span.endTime[1] / NANOS_PER_MS
    this.#oldestEndMs = Math.min(this.#oldestEndMs ?? endMs, endMs)
    this.#pending.push(span)
  }

  async forceFlush(): Promise<void> {
    while (this.#pending.length > 0) {
      const batch = this.#pending.slice(0, EXPORT_BATCH_SPANS)
      await exportBatch(this.exporter, batch)
      this.#pending.splice(0, batch.length)
      this.#exported += batch.length
    }
  }

  // Pending spans are dropped: a failed flush must not be retried at exit.
  shutdown(): Promise<void> {
    return this.exporter.shutdown()
  }
}

function exportBatch(
  exporter: SpanExporter,
  spans: ReadableSpan[]
): Promise<void> {
  return new Promise((resolve, reject) => {
    exporter.export(spans, (result) => {
      if (result.code === EXPORT_SUCCESS_CODE) {
        resolve()
      } else {
        reject(result.error ?? new Error('OTLP trace export failed'))
      }
    })
  })
}

export interface Telemetry {
  tracer: Tracer
  ids: PinnedIdGenerator
  flush(): Promise<void>
  shutdown(): Promise<void>
  pendingSpans(): number
  exportedSpans(): number
  oldestEndMs(): number | undefined
}

// A TRACEPARENT recorded unsampled drops its spans unless the caller asks for everything.
export function telemetryWith(
  spanProcessor: SpanProcessor,
  count: ExportCount,
  resource: Resource,
  ignoreParentSampling: boolean
): Telemetry {
  const ids = new PinnedIdGenerator()
  const root = new AlwaysOnSampler()
  const tracerProvider = new TracerProvider({
    resource,
    sampler: ignoreParentSampling ? root : new ParentBasedSampler({ root }),
    spanLimits: SPAN_LIMITS,
    idGenerator: ids,
    spanProcessors: [spanProcessor]
  })
  return {
    tracer: tracerProvider.getTracer(SCOPE_NAME),
    ids,
    flush: () => spanProcessor.forceFlush(),
    async shutdown() {
      await tracerProvider.shutdown()
    },
    pendingSpans: () => count.pending,
    exportedSpans: () => count.exported,
    oldestEndMs: () => count.oldestEndMs
  }
}

export function createTelemetry(options: {
  dryRun: boolean
  ignoreParentSampling: boolean
}): Telemetry {
  // The later resource wins on merge, so OTEL_* settings override the CI metadata.
  const resource = resourceFromAttributes({
    'service.name': DEFAULT_SERVICE_NAME,
    ...ciResourceAttributes(process.env)
  }).merge(
    detectResources({
      detectors: [resourceAttributesEnvDetector, serviceNameEnvDetector]
    })
  )
  if (options.dryRun) {
    return telemetryWith(
      new SimpleSpanProcessor({ exporter: new ConsoleSpanExporter() }),
      { pending: 0, exported: 0, oldestEndMs: undefined },
      resource,
      options.ignoreParentSampling
    )
  }
  const processor = new SteppedExport(
    new OTLPTraceExporter(traceExporterConfig(process.env))
  )
  return telemetryWith(
    processor,
    processor,
    resource,
    options.ignoreParentSampling
  )
}
