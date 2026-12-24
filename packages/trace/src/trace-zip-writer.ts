// Packages a trace into a zip, as a file or as bytes.
// Ported from Vince Graics' PR #209.

import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'
import { TRACE_ZIP_ENTRIES } from '@wdio/devtools-shared'
import { zipChunks } from './zip-chunks.js'

export interface TraceZipResource {
  /** Path inside the zip, e.g. `resources/page@xxx-12345.jpeg`. */
  resourceName: string
  /** Often a getter that decodes on read: read it once, when the entry is packed. */
  readonly data: Buffer
}

export interface TraceZipInputs {
  /** NDJSON action events (one JSON object per line). */
  traceNdjson: string
  /** NDJSON HAR resource-snapshot entries. Empty buffer when omitted. */
  networkNdjson: Buffer
  /** Human/LLM-readable Markdown transcript. */
  transcriptMd?: string
  /** NDJSON DOM mutation stream (one mutation per line). Omitted/empty → no entry. */
  mutationsNdjson?: Buffer
  /** NDJSON index of stored page resources. Omitted/empty → no entry. */
  pageResourcesNdjson?: Buffer
  /** NDJSON `OrderEvent`s recorded with `recordOrder`. Omitted/empty → no entry. */
  orderNdjson?: Buffer
  /** Files written under `resources/` — typically screenshots + element snapshots. */
  resources: TraceZipResource[]
}

/** The first resource under each name: content-addressed producers can name the same bytes twice, and a zip must not list an entry twice. */
export function uniqueResources(
  resources: readonly TraceZipResource[]
): TraceZipResource[] {
  const seen = new Set<string>()
  return resources.filter((resource) => {
    if (seen.has(resource.resourceName)) {
      return false
    }
    seen.add(resource.resourceName)
    return true
  })
}

function zipEntries(inputs: TraceZipInputs): TraceZipResource[] {
  const streams: [string, string | Buffer | undefined][] = [
    [TRACE_ZIP_ENTRIES.transcript, inputs.transcriptMd],
    [TRACE_ZIP_ENTRIES.mutations, inputs.mutationsNdjson],
    [TRACE_ZIP_ENTRIES.pageResources, inputs.pageResourcesNdjson],
    [TRACE_ZIP_ENTRIES.order, inputs.orderNdjson]
  ]
  const bytes = (data: string | Buffer) =>
    typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  return [
    {
      resourceName: TRACE_ZIP_ENTRIES.trace,
      data: bytes(inputs.traceNdjson)
    },
    { resourceName: TRACE_ZIP_ENTRIES.network, data: inputs.networkNdjson },
    ...streams.flatMap(([resourceName, data]) =>
      data?.length ? [{ resourceName, data: bytes(data) }] : []
    ),
    ...uniqueResources(inputs.resources).map((resource) => ({
      resourceName: `${TRACE_ZIP_ENTRIES.resourcesDir}/${resource.resourceName}`,
      get data() {
        return resource.data
      }
    }))
  ]
}

export function buildTraceZip(inputs: TraceZipInputs): Promise<Buffer> {
  return buffer(zipChunks(zipEntries(inputs)))
}

/** Writes the archive as it is built, under a temporary name until it is whole: one of its own, since two workers can write the same test's path at once. */
export async function writeTraceZipFile(
  inputs: TraceZipInputs,
  zipPath: string
): Promise<void> {
  const partial = `${zipPath}.${randomUUID()}.partial`
  try {
    await pipeline(zipChunks(zipEntries(inputs)), createWriteStream(partial))
    await fs.rename(partial, zipPath)
  } catch (error) {
    await fs.rm(partial, { force: true })
    throw error
  }
}
