import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ARTIFACTS_MANIFEST_VERSION } from '@wdio/devtools-shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ParsedManifest } from '@wdio/devtools-trace/artifacts-manifest-reader'
import { pushManifests } from '../src/push.js'

const MTIME_MS = Date.UTC(2025, 0, 1, 10, 0, 0)

function manifestOf(overrides: Partial<ParsedManifest> = {}): ParsedManifest {
  return {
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
    ],
    ...overrides
  }
}

async function manifestFile(name: string): Promise<string> {
  return path.join(await mkdtemp(path.join(tmpdir(), 'otel-push-')), name)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('pushManifests', () => {
  it('returns the summary instead of writing it', async () => {
    const stdout = vi.spyOn(process.stdout, 'write')
    const result = await pushManifests({
      manifests: [
        {
          file: await manifestFile('devtools-artifacts-s1.json'),
          manifest: manifestOf({ tests: [] }),
          mtimeMs: MTIME_MS
        }
      ],
      env: {},
      warn: vi.fn()
    })
    expect(result).toEqual({
      exitCode: 0,
      summary: 'pushed 0 test(s) from 1 manifest(s) across 1 run(s)',
      unreadable: []
    })
    expect(stdout).not.toHaveBeenCalled()
  })

  it('routes a skipped-manifest warning to warn and writes nothing to stdout', async () => {
    const stdout = vi.spyOn(process.stdout, 'write')
    const warn = vi.fn()
    const result = await pushManifests({
      manifests: [
        {
          file: await manifestFile('devtools-artifacts-s1.json'),
          manifest: manifestOf({
            parent: {
              traceId: '0af7651916cd43dd8448eb211c80319c',
              spanId: 'b7ad6b7169203331',
              traceFlags: 0
            }
          }),
          mtimeMs: MTIME_MS
        }
      ],
      env: {},
      warn
    })
    expect(result.summary).toBe(
      'pushed 0 test(s): all 1 manifest(s) were recorded under an unsampled TRACEPARENT'
    )
    expect(warn).toHaveBeenCalled()
    expect(stdout).not.toHaveBeenCalled()
  })

  it('exits 1 and names a zip requested under traceZips that cannot be read', async () => {
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const file = await manifestFile('devtools-artifacts-s1.json')
    const zipPath = path.join(path.dirname(file), 'traces/s1-login.zip')
    const warn = vi.fn()
    const result = await pushManifests({
      manifests: [
        {
          file,
          manifest: manifestOf({
            artifacts: [
              {
                kind: 'trace',
                path: 'traces/s1-login.zip',
                testUids: ['uid-login'],
                retained: true
              }
            ]
          }),
          mtimeMs: MTIME_MS
        }
      ],
      traceZips: true,
      dryRun: true,
      env: {},
      warn
    })
    expect(result.exitCode).toBe(1)
    expect(result.unreadable).toEqual([zipPath])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(zipPath))
  })
})
