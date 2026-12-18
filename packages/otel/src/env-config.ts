export type Env = Record<string, string | undefined>
export type Attributes = Record<string, string>

const OTLP_DEFAULT_ENDPOINT = 'http://localhost:4318'
const OTLP_TRACES_PATH = 'v1/traces'

function decodeValue(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function parseKeyPairs(raw: string | undefined): Attributes {
  return Object.fromEntries(
    (raw ?? '').split(',').flatMap((pair): [string, string][] => {
      const at = pair.indexOf('=')
      return at > 0
        ? [[pair.slice(0, at).trim(), decodeValue(pair.slice(at + 1).trim())]]
        : []
    })
  )
}

export interface OtlpTraceExporterOptions {
  url: string
  headers: Attributes
  timeoutMillis?: number
  compression?: 'gzip' | 'none'
  tls: { ca?: string; cert?: string; key?: string }
}

function tracesSetting(env: Env, name: string): string | undefined {
  return (
    env[`OTEL_EXPORTER_OTLP_TRACES_${name}`] ||
    env[`OTEL_EXPORTER_OTLP_${name}`] ||
    undefined
  )
}

function positiveNumber(raw: string | undefined): number | undefined {
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : undefined
}

function compressionOf(raw: string | undefined): 'gzip' | 'none' | undefined {
  const value = raw?.trim()
  return value === 'gzip' || value === 'none' ? value : undefined
}

export function otlpTraceExporterOptions(env: Env): OtlpTraceExporterOptions {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT || OTLP_DEFAULT_ENDPOINT
  return {
    url:
      env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ||
      `${endpoint.replace(/\/$/, '')}/${OTLP_TRACES_PATH}`,
    headers: {
      ...parseKeyPairs(env.OTEL_EXPORTER_OTLP_HEADERS),
      ...parseKeyPairs(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS)
    },
    timeoutMillis: positiveNumber(tracesSetting(env, 'TIMEOUT')),
    compression: compressionOf(tracesSetting(env, 'COMPRESSION')),
    tls: {
      ca: tracesSetting(env, 'CERTIFICATE'),
      cert: tracesSetting(env, 'CLIENT_CERTIFICATE'),
      key: tracesSetting(env, 'CLIENT_KEY')
    }
  }
}

export function envResourceAttributes(env: Env): Attributes {
  return {
    ...parseKeyPairs(env.OTEL_RESOURCE_ATTRIBUTES),
    ...(env.OTEL_SERVICE_NAME ? { 'service.name': env.OTEL_SERVICE_NAME } : {})
  }
}
