import { ARTIFACTS_MANIFEST_VERSION } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'
import {
  classifyManifestVersion,
  describeManifestVersions,
  ManifestTooNewError,
  parseArtifactsManifest,
  type ManifestVersionStatus,
  type ParsedManifest
} from '../src/artifacts-manifest-reader.js'

const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736'
const SPAN_ID = '00f067aa0ba902b7'

const valid: ParsedManifest = {
  manifestVersion: ARTIFACTS_MANIFEST_VERSION,
  sessionId: 's1',
  artifacts: [
    { kind: 'trace', path: 'traces/a.zip', testUids: ['u1'], retained: true }
  ],
  tests: [
    {
      uid: 'u1',
      title: 'a',
      specFile: 'a.spec.ts',
      state: 'passed',
      attempt: 0
    }
  ]
}

describe('parseArtifactsManifest', () => {
  it('accepts a well-formed manifest', () => {
    expect(parseArtifactsManifest(valid, 'm.json')).toEqual(valid)
  })

  it('throws naming the keys it found when the shape is wrong', () => {
    expect(() =>
      parseArtifactsManifest(
        {
          manifestVersion: ARTIFACTS_MANIFEST_VERSION,
          sessionId: 's1',
          tests: []
        },
        'm.json'
      )
    ).toThrow(
      'm.json is not an artifacts manifest: expected sessionId, artifacts, tests (artifacts and tests with their fields); found manifestVersion, sessionId, tests'
    )
  })

  it('drops a key it does not know rather than passing it through', () => {
    expect(
      parseArtifactsManifest({ ...valid, cwd: '/somewhere' }, 'm.json')
    ).not.toHaveProperty('cwd')
  })

  it('rejects an attempt that ends before it starts, naming it', () => {
    const attempt = {
      attempt: 0,
      state: 'passed',
      startTime: 5,
      endTime: 2,
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      final: true
    }
    expect(() =>
      parseArtifactsManifest(
        { ...valid, tests: [{ ...valid.tests[0], attempts: [attempt] }] },
        'm.json'
      )
    ).toThrow(
      'm.json is not an artifacts manifest: tests[0].attempts[0].endTime is earlier than its startTime'
    )
  })

  it('rejects a test that ends before it starts, naming it', () => {
    expect(() =>
      parseArtifactsManifest(
        { ...valid, tests: [{ ...valid.tests[0], startTime: 5, endTime: 2 }] },
        'm.json'
      )
    ).toThrow(
      'm.json is not an artifacts manifest: tests[0].endTime is earlier than its startTime'
    )
  })

  it('rejects an artifact without a boolean retained flag', () => {
    const broken = {
      ...valid,
      artifacts: [{ kind: 'trace', path: 'a.zip', testUids: [] }]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'is not an artifacts manifest'
    )
  })

  it('rejects an artifact whose kind is not trace, video or screenshot', () => {
    const broken = {
      ...valid,
      artifacts: [{ ...valid.artifacts[0], kind: 'har' }]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'm.json is not an artifacts manifest'
    )
  })

  it('accepts video and screenshot artifacts', () => {
    const media = {
      ...valid,
      artifacts: ['video', 'screenshot'].map((kind) => ({
        ...valid.artifacts[0],
        kind
      }))
    }
    expect(parseArtifactsManifest(media, 'm.json').artifacts).toHaveLength(2)
  })

  it('keeps a test with no state, with attempt 0', () => {
    const stateless = {
      ...valid,
      tests: [{ uid: 'u2', title: 'b', specFile: 'b.spec.ts' }]
    }
    expect(parseArtifactsManifest(stateless, 'm.json').tests).toEqual([
      { uid: 'u2', title: 'b', specFile: 'b.spec.ts', attempt: 0 }
    ])
  })

  it('keeps a stateless step-shaped entry whose owner is absent', () => {
    const orphan = {
      ...valid,
      tests: [{ uid: 'u9:step:0', title: 'Given', specFile: 'a.feature' }]
    }
    expect(parseArtifactsManifest(orphan, 'm.json').tests).toHaveLength(1)
  })

  it('names the index and keys of a malformed test entry', () => {
    const broken = {
      ...valid,
      tests: [
        valid.tests[0],
        { uid: 'step-1', specFile: 'a.feature', state: 5 }
      ]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'm.json is not an artifacts manifest: expected sessionId, artifacts, tests (artifacts and tests with their fields); found manifestVersion, sessionId, artifacts, tests; tests[1] is not a test (keys: uid, specFile, state)'
    )
  })
})

describe('parseArtifactsManifest timing and keys', () => {
  it('keeps the optional timing, error and artifact key fields', () => {
    const timed: ParsedManifest = {
      ...valid,
      artifacts: [{ ...valid.artifacts[0], key: 'u1' }],
      tests: [
        {
          ...valid.tests[0],
          startTime: 1,
          endTime: 2,
          durationMs: 1,
          error: 'boom'
        }
      ]
    }
    expect(parseArtifactsManifest(timed, 'm.json')).toEqual(timed)
  })

  it('rejects a non-numeric timing field', () => {
    const broken = {
      ...valid,
      tests: [{ ...valid.tests[0], endTime: '2025-01-01' }]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'tests[0] is not a test'
    )
  })
})

describe('parseArtifactsManifest run identity and attempts', () => {
  const attempt = {
    attempt: 0,
    state: 'passed',
    startTime: 1,
    endTime: 2,
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    final: true
  }
  const stamped = {
    ...valid,
    runId: 'run-7',
    parent: {
      traceId: TRACE_ID,
      spanId: SPAN_ID,
      traceFlags: 1,
      traceState: 'vendor=x'
    },
    tests: [{ ...valid.tests[0], attempts: [attempt] }]
  }

  it('accepts a manifest with a run id, a parent and per-attempt ids', () => {
    expect(parseArtifactsManifest(stamped, 'm.json')).toEqual(stamped)
  })

  it('accepts a manifest from before attempts existed', () => {
    expect(parseArtifactsManifest(valid, 'm.json')).toEqual(valid)
  })

  it('rejects a trace id that is not 32 lowercase hex characters', () => {
    const broken = {
      ...stamped,
      tests: [{ ...valid.tests[0], attempts: [{ ...attempt, traceId: 'abc' }] }]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'is not an artifacts manifest'
    )
  })

  it.each([
    ['uppercase', SPAN_ID.toUpperCase()],
    ['15-character', SPAN_ID.slice(1)]
  ])('rejects a %s span id', (_, spanId) => {
    const broken = {
      ...stamped,
      tests: [{ ...valid.tests[0], attempts: [{ ...attempt, spanId }] }]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'is not an artifacts manifest'
    )
  })

  it.each([
    ['trace', { traceId: '0'.repeat(32) }],
    ['span', { spanId: '0'.repeat(16) }]
  ])('rejects an all-zero %s id, which W3C reserves as invalid', (_, ids) => {
    const broken = {
      ...stamped,
      tests: [{ ...valid.tests[0], attempts: [{ ...attempt, ...ids }] }]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'is not an artifacts manifest'
    )
  })

  it.each([
    ['none', [{ ...attempt, final: undefined }]],
    ['two', [attempt, { ...attempt, attempt: 1 }]]
  ])('rejects attempts with %s stamped final', (_, attempts) => {
    const broken = { ...stamped, tests: [{ ...valid.tests[0], attempts }] }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'is not an artifacts manifest'
    )
  })

  it('rejects an attempt without a start time', () => {
    const { startTime: _omitted, ...rest } = attempt
    const broken = {
      ...stamped,
      tests: [{ ...valid.tests[0], attempts: [rest] }]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'is not an artifacts manifest'
    )
  })

  it('rejects a parent whose trace flags are out of byte range', () => {
    const broken = {
      ...stamped,
      parent: { ...stamped.parent, traceFlags: 256 }
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'm.json is not an artifacts manifest: parent.traceFlags must be an integer 0-255, found 256 (number)'
    )
  })

  it('rejects a non-string run id', () => {
    expect(() =>
      parseArtifactsManifest({ ...valid, runId: 7 }, 'm.json')
    ).toThrow('is not an artifacts manifest')
  })
})

describe('parseArtifactsManifest specific reasons', () => {
  const ok = valid.tests[0]
  const attempt = {
    attempt: 0,
    state: 'passed',
    startTime: 1,
    endTime: 2,
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    final: true
  }
  const withFourTests = (fourth: unknown) => ({
    ...valid,
    tests: [ok, ok, ok, fourth]
  })

  it('names a parent trace flag that is a string', () => {
    const broken = {
      ...valid,
      parent: { traceId: TRACE_ID, spanId: SPAN_ID, traceFlags: '01' }
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'm.json is not an artifacts manifest: parent.traceFlags must be an integer 0-255, found "01" (string)'
    )
  })

  it('names a test whose attempts have no record marked final', () => {
    const broken = withFourTests({
      ...ok,
      attempts: [{ ...attempt, final: undefined }]
    })
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'm.json is not an artifacts manifest: tests[3].attempts has no record marked final'
    )
  })

  it('names a test whose attempts have two records marked final', () => {
    const broken = withFourTests({
      ...ok,
      attempts: [attempt, { ...attempt, attempt: 1 }]
    })
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'm.json is not an artifacts manifest: tests[3].attempts has 2 records marked final'
    )
  })

  it('names the attempt whose trace id is malformed', () => {
    const broken = withFourTests({
      ...ok,
      attempts: [
        attempt,
        { ...attempt, attempt: 1, final: false, traceId: 'abc' }
      ]
    })
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'm.json is not an artifacts manifest: tests[3].attempts[1].traceId is not a 32-hex trace id'
    )
  })

  it('names the attempt whose span id is malformed', () => {
    const broken = withFourTests({
      ...ok,
      attempts: [
        attempt,
        { ...attempt, attempt: 1, final: false, spanId: SPAN_ID.toUpperCase() }
      ]
    })
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'm.json is not an artifacts manifest: tests[3].attempts[1].spanId is not a 16-hex span id'
    )
  })

  it('names a test entry with no string uid', () => {
    const { uid: _omitted, ...rest } = ok
    expect(() => parseArtifactsManifest(withFourTests(rest), 'm.json')).toThrow(
      'm.json is not an artifacts manifest: tests[3] has no string uid'
    )
  })
})

describe('parseArtifactsManifest run environment', () => {
  it('accepts the browser and platform fields and an attempt error', () => {
    const environment = {
      ...valid,
      browserName: 'chrome',
      browserVersion: '120',
      platformName: 'linux',
      tests: [
        {
          ...valid.tests[0],
          attempts: [
            {
              attempt: 0,
              state: 'failed',
              startTime: 1,
              traceId: TRACE_ID,
              spanId: SPAN_ID,
              final: true,
              error: 'boom'
            }
          ]
        }
      ]
    }
    expect(parseArtifactsManifest(environment, 'm.json')).toEqual(environment)
  })

  it('rejects a browser name that is not a string', () => {
    expect(() =>
      parseArtifactsManifest({ ...valid, browserName: 7 }, 'm.json')
    ).toThrow('is not an artifacts manifest')
  })
})

describe('parseArtifactsManifest version', () => {
  it.each([
    ['none', { manifestVersion: undefined }],
    ['0', { manifestVersion: 0 }],
    ['1', { manifestVersion: 1 }]
  ])(
    'rejects a manifest of version %s, naming the version it reads',
    (found, version) => {
      const { manifestVersion: _omitted, ...rest } = valid
      expect(() =>
        parseArtifactsManifest({ ...rest, ...version }, 'm.json')
      ).toThrow(
        `m.json is not an artifacts manifest: manifest version ${found}, this @wdio/opentelemetry reads version 2; record the run with a current devtools adapter`
      )
    }
  )

  it('reads the current version', () => {
    expect(parseArtifactsManifest(valid, 'm.json').manifestVersion).toBe(
      ARTIFACTS_MANIFEST_VERSION
    )
  })

  it('skips a manifest newer than the current version with a warning', () => {
    const message =
      'm.json: manifest version 3 is newer than this @wdio/opentelemetry reads (max 2); upgrade @wdio/opentelemetry'
    expect(() =>
      parseArtifactsManifest({ ...valid, manifestVersion: 3 }, 'm.json')
    ).toThrow(ManifestTooNewError)
    expect(() =>
      parseArtifactsManifest({ ...valid, manifestVersion: 3 }, 'm.json')
    ).toThrow(message)
  })

  it('reports the version before a versionless manifest whose attempts lack a final record', () => {
    const { manifestVersion: _omitted, ...rest } = valid
    const attempts = [
      {
        attempt: 0,
        state: 'passed',
        startTime: 1,
        traceId: TRACE_ID,
        spanId: SPAN_ID
      }
    ]
    expect(() =>
      parseArtifactsManifest(
        { ...rest, tests: [{ ...valid.tests[0], attempts }] },
        'm.json'
      )
    ).toThrow(
      'm.json is not an artifacts manifest: manifest version none, this @wdio/opentelemetry reads version 2; record the run with a current devtools adapter'
    )
  })

  it('reports the version before a version-1 manifest whose attempts are malformed', () => {
    expect(() =>
      parseArtifactsManifest(
        {
          ...valid,
          manifestVersion: 1,
          tests: [{ ...valid.tests[0], attempts: [{ attempt: 0 }] }]
        },
        'm.json'
      )
    ).toThrow('manifest version 1, this @wdio/opentelemetry reads version 2')
  })
})

describe('parseArtifactsManifest attempt numbers and testUids', () => {
  const attempt = {
    attempt: 0,
    startTime: 1,
    traceId: TRACE_ID,
    spanId: SPAN_ID,
    final: true
  }

  it.each([-1, 0.5])('rejects an attempt record numbered %s', (number) => {
    const broken = {
      ...valid,
      tests: [
        { ...valid.tests[0], attempts: [{ ...attempt, attempt: number }] }
      ]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      `tests[0].attempts[0].attempt must be a non-negative integer, found ${number} (number)`
    )
  })

  it.each([-1, 1.5])('rejects a test whose attempt is %s', (number) => {
    const broken = { ...valid, tests: [{ ...valid.tests[0], attempt: number }] }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      `tests[0].attempt must be a non-negative integer, found ${number} (number)`
    )
  })

  it('rejects a testUids element that is not a string', () => {
    const broken = {
      ...valid,
      artifacts: [{ ...valid.artifacts[0], testUids: ['u1', 7] }]
    }
    expect(() => parseArtifactsManifest(broken, 'm.json')).toThrow(
      'artifacts[0].testUids must hold only strings'
    )
  })
})

describe('manifest version range', () => {
  const range = { min: 1, max: 3 }

  it.each<[unknown, ManifestVersionStatus]>([
    [1, 'supported'],
    [2, 'supported'],
    [3, 'supported'],
    [0, 'unsupported'],
    [2.5, 'unsupported'],
    ['2', 'unsupported'],
    [undefined, 'unsupported'],
    [4, 'newer']
  ])('classifies version %s as %s within 1-3', (version, status) => {
    expect(classifyManifestVersion(version, range)).toBe(status)
  })

  it('names a single version or a range', () => {
    expect(describeManifestVersions({ min: 2, max: 2 })).toBe('version 2')
    expect(describeManifestVersions(range)).toBe('versions 1-3')
  })
})
