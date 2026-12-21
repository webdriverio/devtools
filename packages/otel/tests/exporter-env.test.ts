import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTelemetry } from '../src/providers.js'

const SHORT_TIMEOUT_MS = '200'

const servers: Server[] = []

async function startCollector(
  answer: boolean
): Promise<{ endpoint: string; requests: IncomingMessage[] }> {
  const requests: IncomingMessage[] = []
  const server = createServer((request, response) => {
    requests.push(request)
    request.resume()
    request.on('end', () => {
      if (answer) {
        response.end()
      }
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { endpoint: `http://127.0.0.1:${port}`, requests }
}

async function pushOneSpan(): Promise<void> {
  const telemetry = createTelemetry({
    dryRun: false,
    ignoreParentSampling: false
  })
  try {
    telemetry.tracer.startSpan('probe').end()
    await telemetry.flush()
  } finally {
    await telemetry.shutdown()
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

describe('stock OTLPTraceExporter with the OTEL_EXPORTER_OTLP_* env', () => {
  it('exports to the endpoint and sends the headers the env names', async () => {
    const collector = await startCollector(true)
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', collector.endpoint)
    vi.stubEnv('OTEL_EXPORTER_OTLP_HEADERS', 'x-team=ci')
    await pushOneSpan()
    expect(collector.requests.map((request) => request.url)).toEqual([
      '/v1/traces'
    ])
    expect(collector.requests[0]?.headers['x-team']).toBe('ci')
  })

  it('compresses the body the way the env names', async () => {
    const collector = await startCollector(true)
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', collector.endpoint)
    vi.stubEnv('OTEL_EXPORTER_OTLP_COMPRESSION', 'gzip')
    await pushOneSpan()
    expect(collector.requests[0]?.headers['content-encoding']).toBe('gzip')
  })

  it('gives up after the timeout the env names', async () => {
    const collector = await startCollector(false)
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', collector.endpoint)
    vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_TIMEOUT', SHORT_TIMEOUT_MS)
    await expect(pushOneSpan()).rejects.toThrow()
  })
})
