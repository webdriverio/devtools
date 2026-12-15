import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
  classifyManifestVersion,
  parseArtifactsManifest,
  READ_MANIFEST_VERSIONS
} from '@wdio/devtools-trace/artifacts-manifest-reader'
import { describe } from './artifact-sources.js'
import type { ManifestInput } from './to-telemetry.js'

class ManifestTooNewError extends Error {}

function checkVersion(json: unknown, absolute: string): void {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return
  }
  const version = (json as { manifestVersion?: unknown }).manifestVersion
  if (classifyManifestVersion(version, READ_MANIFEST_VERSIONS) === 'newer') {
    throw new ManifestTooNewError(
      `${absolute}: manifest version ${version} is newer than this @wdio/opentelemetry reads (max ${READ_MANIFEST_VERSIONS.max}); upgrade @wdio/opentelemetry`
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
