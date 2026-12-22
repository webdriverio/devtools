import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTelemetry } from '../src/providers.js'

describe('createTelemetry', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('applies CI metadata, then OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES from process.env', async () => {
    vi.stubEnv('GITHUB_ACTIONS', 'true')
    vi.stubEnv('GITHUB_WORKFLOW', 'e2e')
    vi.stubEnv('GITHUB_SHA', 'abc123')
    vi.stubEnv('GITLAB_CI', '')
    vi.stubEnv('OTEL_SERVICE_NAME', 'checkout')
    vi.stubEnv(
      'OTEL_RESOURCE_ATTRIBUTES',
      'service.name=other,cicd.pipeline.name=from-env,deployment.environment=ci'
    )
    const dir = vi.spyOn(console, 'dir').mockImplementation(() => {})
    const telemetry = createTelemetry({
      dryRun: true,
      ignoreParentSampling: false
    })
    telemetry.tracer.startSpan('probe').end()
    await telemetry.flush()
    await telemetry.shutdown()
    expect(dir.mock.calls[0][0]).toMatchObject({
      resource: {
        attributes: {
          'service.name': 'checkout',
          'cicd.pipeline.name': 'from-env',
          'deployment.environment': 'ci',
          'vcs.ref.head.revision': 'abc123'
        }
      }
    })
  })
})
