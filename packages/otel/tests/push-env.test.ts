import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { ARTIFACTS_MANIFEST_VERSION } from '@wdio/devtools-shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pushManifests } from '../src/push.js'
import type { ManifestInput } from '../src/to-telemetry.js'

const manifest: ManifestInput = {
  file: 'devtools-artifacts-s1.json',
  manifest: {
    manifestVersion: ARTIFACTS_MANIFEST_VERSION,
    sessionId: 's1',
    artifacts: [],
    tests: [
      {
        uid: 'uid-login',
        title: 'logs in',
        specFile: 'specs/login.spec.ts',
        state: 'passed',
        attempt: 0
      }
    ]
  },
  mtimeMs: 0
}

describe('pushManifests with a supplied env', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('exports to the endpoint and headers the env names, not process.env', async () => {
    const requests: { url?: string; team?: string }[] = []
    const collector = http.createServer((req, res) => {
      requests.push({ url: req.url, team: req.headers['x-team'] as string })
      req.resume()
      res.end()
    })
    await new Promise<void>((resolve) =>
      collector.listen(0, '127.0.0.1', resolve)
    )
    const { port } = collector.address() as AddressInfo
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', 'http://127.0.0.1:1')
    try {
      const result = await pushManifests({
        manifests: [manifest],
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
          OTEL_EXPORTER_OTLP_HEADERS: 'x-team=ci'
        },
        warn: vi.fn()
      })
      expect(result.exitCode).toBe(0)
      expect(requests).toEqual([{ url: '/v1/traces', team: 'ci' }])
    } finally {
      collector.closeAllConnections()
      collector.close()
    }
  })

  it('sends no header from process.env when env is supplied', async () => {
    const requests: { team?: string; authorization?: string }[] = []
    const collector = http.createServer((req, res) => {
      requests.push({
        team: req.headers['x-team'] as string,
        authorization: req.headers.authorization
      })
      req.resume()
      res.end()
    })
    await new Promise<void>((resolve) =>
      collector.listen(0, '127.0.0.1', resolve)
    )
    const { port } = collector.address() as AddressInfo
    vi.stubEnv('OTEL_EXPORTER_OTLP_HEADERS', 'authorization=Bearer%20X')
    try {
      const result = await pushManifests({
        manifests: [manifest],
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`,
          OTEL_EXPORTER_OTLP_HEADERS: 'x-team=ci'
        },
        warn: vi.fn()
      })
      expect(result.exitCode).toBe(0)
      expect(requests).toEqual([{ team: 'ci', authorization: undefined }])
    } finally {
      collector.closeAllConnections()
      collector.close()
    }
  })
})
