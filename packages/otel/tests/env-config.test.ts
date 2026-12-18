import { describe, expect, it, vi, afterEach } from 'vitest'
import { envResourceAttributes } from '../src/env-config.js'
import { resourceAttributes } from '../src/providers.js'

describe('envResourceAttributes', () => {
  it('takes OTEL_SERVICE_NAME over a service.name in OTEL_RESOURCE_ATTRIBUTES', () => {
    expect(
      envResourceAttributes({
        OTEL_SERVICE_NAME: 'checkout',
        OTEL_RESOURCE_ATTRIBUTES: 'service.name=other,deployment.environment=ci'
      })
    ).toEqual({ 'service.name': 'checkout', 'deployment.environment': 'ci' })
  })
})

describe('resourceAttributes', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reads no resource setting from process.env', () => {
    vi.stubEnv('OTEL_SERVICE_NAME', 'from-process')
    expect(resourceAttributes({}, {})).toEqual({
      'service.name': 'devtools-tests'
    })
  })
})
