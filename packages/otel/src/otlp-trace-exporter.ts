import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { ReadableSpan } from '@opentelemetry/sdk-trace'
import { OTLPExporterBase } from '@opentelemetry/otlp-exporter-base'
import {
  createOtlpHttpExportDelegate,
  httpAgentFactoryFromOptions
} from '@opentelemetry/otlp-exporter-base/node-http'
import {
  JsonTraceSerializer,
  TraceExporterMetricsHelper
} from '@opentelemetry/otlp-transformer'
import type { OtlpTraceExporterOptions } from './env-config.js'

const SPAN_EXPORTER_COMPONENT = 'otlp_http_span_exporter'
const DEFAULT_TIMEOUT_MS = 10_000
const CONCURRENCY_LIMIT = 30

function readPem(file: string | undefined): Buffer | undefined {
  return file === undefined ? undefined : readFileSync(path.resolve(file))
}

// OTLPTraceExporter merges process.env's headers over the ones it is given, so it would send an unrelated token.
export class SuppliedEnvTraceExporter extends OTLPExporterBase<ReadableSpan[]> {
  constructor({
    url,
    headers,
    timeoutMillis,
    compression,
    tls
  }: OtlpTraceExporterOptions) {
    super(
      createOtlpHttpExportDelegate(
        {
          url,
          headers: async () => ({
            ...headers,
            'Content-Type': 'application/json'
          }),
          timeoutMillis: timeoutMillis ?? DEFAULT_TIMEOUT_MS,
          concurrencyLimit: CONCURRENCY_LIMIT,
          compression: compression ?? 'none',
          agentFactory: httpAgentFactoryFromOptions({
            keepAlive: true,
            ca: readPem(tls.ca),
            cert: readPem(tls.cert),
            key: readPem(tls.key)
          })
        },
        JsonTraceSerializer,
        SPAN_EXPORTER_COMPONENT,
        TraceExporterMetricsHelper,
        undefined
      )
    )
  }
}
