import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ARTIFACTS_MANIFEST_VERSION } from '@wdio/devtools-shared'
import {
  READ_MANIFEST_VERSIONS,
  describeManifestVersions
} from '@wdio/devtools-trace/artifacts-manifest-reader'
import { loadManifests } from '../src/load-manifests.js'

const manifest = (manifestVersion: number) => ({
  manifestVersion,
  sessionId: 's1',
  artifacts: [],
  tests: []
})

describe('loadManifests', () => {
  let dir: string
  let current: string
  let newer: string
  let old: string

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'otel-load-'))
    current = path.join(dir, 'current.json')
    newer = path.join(dir, 'newer.json')
    old = path.join(dir, 'old.json')
    await writeFile(
      current,
      JSON.stringify(manifest(ARTIFACTS_MANIFEST_VERSION))
    )
    await writeFile(
      newer,
      JSON.stringify(manifest(ARTIFACTS_MANIFEST_VERSION + 1))
    )
    await writeFile(old, JSON.stringify(manifest(0)))
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('loads the current version, skips a newer one and reports an older one as a problem', () => {
    const { loaded, problems, skipped } = loadManifests([current, newer, old])

    expect(loaded.map((input) => input.file)).toEqual([current])
    expect(skipped).toEqual([
      `${newer}: manifest version ${ARTIFACTS_MANIFEST_VERSION + 1} was written by a newer devtools than this reader supports (max ${READ_MANIFEST_VERSIONS.max}); upgrade @wdio/opentelemetry or the tool reading it`
    ])
    expect(problems).toEqual([
      `${old} is not an artifacts manifest: manifest version 0, expected ${describeManifestVersions(READ_MANIFEST_VERSIONS)}; record the run with a current devtools adapter`
    ])
  })

  it('reports a manifest with no version as a problem, naming it none', async () => {
    const { manifestVersion: _omitted, ...versionless } = manifest(
      ARTIFACTS_MANIFEST_VERSION
    )
    const file = path.join(dir, 'versionless.json')
    await writeFile(file, JSON.stringify(versionless))
    expect(loadManifests([file]).problems).toEqual([
      `${file} is not an artifacts manifest: manifest version none, expected ${describeManifestVersions(READ_MANIFEST_VERSIONS)}; record the run with a current devtools adapter`
    ])
  })

  it('loads nothing when every manifest is newer, and skips each one', () => {
    const { loaded, problems, skipped } = loadManifests([newer])
    expect(loaded).toEqual([])
    expect(problems).toEqual([])
    expect(skipped).toHaveLength(1)
  })
})
