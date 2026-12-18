export type Env = Record<string, string | undefined>
export type Attributes = Record<string, string>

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

export function envResourceAttributes(env: Env): Attributes {
  return {
    ...parseKeyPairs(env.OTEL_RESOURCE_ATTRIBUTES),
    ...(env.OTEL_SERVICE_NAME ? { 'service.name': env.OTEL_SERVICE_NAME } : {})
  }
}
