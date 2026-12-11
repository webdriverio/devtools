import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe } from './artifact-sources.js'
import type { ManifestInput } from './to-telemetry.js'
import { parseArtifactsManifest } from '@wdio/devtools-trace/artifacts-manifest-reader'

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
  return {
    file: absolute,
    manifest: parseArtifactsManifest(json, absolute),
    mtimeMs: statSync(absolute).mtimeMs
  }
}

export function loadManifests(files: string[]): {
  loaded: ManifestInput[]
  problems: string[]
} {
  const loaded: ManifestInput[] = []
  const problems: string[] = []
  for (const file of files) {
    try {
      loaded.push(loadManifest(file))
    } catch (error) {
      problems.push(describe(error))
    }
  }
  return { loaded, problems }
}
