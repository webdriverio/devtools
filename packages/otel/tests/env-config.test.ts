import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  envResourceAttributes,
  otlpTraceExporterOptions
} from '../src/env-config.js'
import { resourceAttributes } from '../src/providers.js'

describe('otlpTraceExporterOptions', () => {
  it('defaults to the local collector when the env names none', () => {
    expect(otlpTraceExporterOptions({})).toEqual({
      url: 'http://localhost:4318/v1/traces',
      headers: {},
      tls: {}
    })
  })

  it('reads timeout, compression and TLS, the traces name winning over the generic one', () => {
    expect(
      otlpTraceExporterOptions({
        OTEL_EXPORTER_OTLP_TIMEOUT: '5000',
        OTEL_EXPORTER_OTLP_TRACES_TIMEOUT: '2000',
        OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip',
        OTEL_EXPORTER_OTLP_CERTIFICATE: '/ca.pem',
        OTEL_EXPORTER_OTLP_CLIENT_KEY: '/key.pem'
      })
    ).toMatchObject({
      timeoutMillis: 2000,
      compression: 'gzip',
      tls: { ca: '/ca.pem', key: '/key.pem' }
    })
  })

  it('falls back to the generic timeout and compression when the traces ones are invalid', () => {
    expect(
      otlpTraceExporterOptions({
        OTEL_EXPORTER_OTLP_TIMEOUT: '5000',
        OTEL_EXPORTER_OTLP_TRACES_TIMEOUT: '0',
        OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip',
        OTEL_EXPORTER_OTLP_TRACES_COMPRESSION: 'zstd'
      })
    ).toMatchObject({ timeoutMillis: 5000, compression: 'gzip' })
  })

  it('appends the traces path to the endpoint, keeping its path', () => {
    expect(
      otlpTraceExporterOptions({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example/otlp/'
      }).url
    ).toBe('https://collector.example/otlp/v1/traces')
  })

  it('uses the traces endpoint as given over the general one', () => {
    expect(
      otlpTraceExporterOptions({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example',
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://traces.example/custom'
      }).url
    ).toBe('https://traces.example/custom')
  })

  it('merges the headers with the traces ones winning and values decoded', () => {
    expect(
      otlpTraceExporterOptions({
        OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Bearer%20abc,x-team=a',
        OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'x-team=b'
      }).headers
    ).toEqual({ Authorization: 'Bearer abc', 'x-team': 'b' })
  })

  it('keeps a header value that is not valid percent-encoding as it was written', () => {
    expect(
      otlpTraceExporterOptions({
        OTEL_EXPORTER_OTLP_HEADERS: 'x-raw=100%,x-ok=a%20b'
      }).headers
    ).toEqual({ 'x-raw': '100%', 'x-ok': 'a b' })
  })
})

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
