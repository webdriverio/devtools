import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  ARTIFACTS_MANIFEST_VERSION,
  MIN_ARTIFACTS_MANIFEST_VERSION
} from '@wdio/devtools-shared'
import { parseArtifactsManifest } from '@wdio/devtools-trace/artifacts-manifest-reader'
import { describe } from './artifact-sources.js'
import type { ManifestInput } from './to-telemetry.js'

class ManifestTooNewError extends Error {}

const READS_VERSIONS =
  MIN_ARTIFACTS_MANIFEST_VERSION === ARTIFACTS_MANIFEST_VERSION
    ? `version ${ARTIFACTS_MANIFEST_VERSION}`
    : `versions ${MIN_ARTIFACTS_MANIFEST_VERSION}-${ARTIFACTS_MANIFEST_VERSION}`

function checkVersion(json: unknown, absolute: string): void {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return
  }
  const version = (json as { manifestVersion?: unknown }).manifestVersion
  if (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version > ARTIFACTS_MANIFEST_VERSION
  ) {
    throw new ManifestTooNewError(
      `${absolute}: manifest version ${version} is newer than this @wdio/opentelemetry reads (max ${ARTIFACTS_MANIFEST_VERSION}); upgrade @wdio/opentelemetry`
    )
  }
  if (typeof version !== 'number' || version < MIN_ARTIFACTS_MANIFEST_VERSION) {
    const shown = version === undefined ? 'none' : String(version)
    throw new Error(
      `${absolute} is not an artifacts manifest: manifest version ${shown}, this @wdio/opentelemetry reads ${READS_VERSIONS}; record the run with a current devtools adapter`
    )
  }
}

function loadManifest(file: string): ManifestInput {
  const absolute = path.resolve(file)
  let text: string
  try {
    text = readFileSync(absolute, 'utf8')
  } catch (error) {
    throw new Error(`cannot read ${absolute}: ${describe(error)}`)
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    throw new Error(`${absolute} is not valid JSON: ${describe(error)}`)
  }
  checkVersion(json, absolute)
  return {
    file: absolute,
    manifest: parseArtifactsManifest(json, absolute),
    mtimeMs: statSync(absolute).mtimeMs
  }
}

export function loadManifests(files: string[]): {
  loaded: ManifestInput[]
  problems: string[]
  skipped: string[]
} {
  const loaded: ManifestInput[] = []
  const problems: string[] = []
  const skipped: string[] = []
  for (const file of files) {
    try {
      loaded.push(loadManifest(file))
    } catch (error) {
      if (error instanceof ManifestTooNewError) {
        skipped.push(error.message)
      } else {
        problems.push(describe(error))
      }
    }
  }
  return { loaded, problems, skipped }
}
