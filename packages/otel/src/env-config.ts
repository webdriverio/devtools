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

export function otlpTraceExporterOptions(env: Env): {
  url: string
  headers: Attributes
} {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT || OTLP_DEFAULT_ENDPOINT
  return {
    url:
      env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ||
      `${endpoint.replace(/\/$/, '')}/${OTLP_TRACES_PATH}`,
    headers: {
      ...parseKeyPairs(env.OTEL_EXPORTER_OTLP_HEADERS),
      ...parseKeyPairs(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS)
    }
  }
}

export function envResourceAttributes(env: Env): Attributes {
  return {
    ...parseKeyPairs(env.OTEL_RESOURCE_ATTRIBUTES),
    ...(env.OTEL_SERVICE_NAME ? { 'service.name': env.OTEL_SERVICE_NAME } : {})
  }
}
