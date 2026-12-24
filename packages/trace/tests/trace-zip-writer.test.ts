// The zip layout is a cross-package contract: `backend`'s reader matches entries
// by these names and cannot import this package to check. These tests pin the
// writer's output to `TRACE_ZIP_ENTRIES` in shared, so renaming an entry on one
// side fails here rather than when someone opens a real trace.

import { randomBytes } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { buildTraceZip, type TraceZipInputs } from '@wdio/devtools-trace'
import { writeTraceZipFile } from '@wdio/devtools-trace/trace-zip-writer'
import { ENTRIES_AHEAD } from '@wdio/devtools-trace/zip-chunks'
import { TRACE_ZIP_ENTRIES } from '@wdio/devtools-shared'
import { unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

function inputs(overrides: Partial<TraceZipInputs> = {}): TraceZipInputs {
  return {
    traceNdjson: '{"type":"before","callId":"call@1"}\n',
    networkNdjson: Buffer.from('{"startedDateTime":"2026-01-01T00:00:00Z"}\n'),
    resources: [],
    ...overrides
  }
}

const entriesOf = async (input: TraceZipInputs): Promise<string[]> =>
  Object.keys(unzipSync(new Uint8Array(await buildTraceZip(input)))).sort()

describe('buildTraceZip', () => {
  it('produces an archive the same unzip the reader uses can open', async () => {
    const zip = await buildTraceZip(inputs())
    expect(() => unzipSync(new Uint8Array(zip))).not.toThrow()
  })

  it('names the action stream and network stream per the shared contract', async () => {
    expect(await entriesOf(inputs())).toEqual([
      TRACE_ZIP_ENTRIES.network,
      TRACE_ZIP_ENTRIES.trace
    ])
  })

  it('round-trips the action stream bytes unchanged', async () => {
    const traceNdjson = '{"type":"after","callId":"call@1","endTime":5}\n'
    const files = unzipSync(
      new Uint8Array(await buildTraceZip(inputs({ traceNdjson })))
    )
    expect(Buffer.from(files[TRACE_ZIP_ENTRIES.trace]!).toString()).toBe(
      traceNdjson
    )
  })

  it('adds the transcript entry only when a transcript was built', async () => {
    expect(await entriesOf(inputs())).not.toContain(
      TRACE_ZIP_ENTRIES.transcript
    )
    expect(await entriesOf(inputs({ transcriptMd: '# Run\n' }))).toContain(
      TRACE_ZIP_ENTRIES.transcript
    )
  })

  it('adds the mutation stream only when mutations were captured', async () => {
    expect(
      await entriesOf(inputs({ mutationsNdjson: Buffer.alloc(0) }))
    ).not.toContain(TRACE_ZIP_ENTRIES.mutations)
    expect(
      await entriesOf(
        inputs({ mutationsNdjson: Buffer.from('{"type":"childList"}\n') })
      )
    ).toContain(TRACE_ZIP_ENTRIES.mutations)
  })

  it('writes resources under the shared resources directory', async () => {
    const entries = await entriesOf(
      inputs({
        resources: [
          { resourceName: 'page@1-1000.jpeg', data: Buffer.from([1, 2, 3]) },
          { resourceName: 'call@1-snapshot.txt', data: Buffer.from('hi') }
        ]
      })
    )
    expect(entries).toContain(
      `${TRACE_ZIP_ENTRIES.resourcesDir}/page@1-1000.jpeg`
    )
    expect(entries).toContain(
      `${TRACE_ZIP_ENTRIES.resourcesDir}/call@1-snapshot.txt`
    )
  })

  it('keeps resource bytes intact', async () => {
    const data = Buffer.from([0x89, 0x50, 0x4e, 0x47])
    const files = unzipSync(
      new Uint8Array(
        await buildTraceZip(
          inputs({ resources: [{ resourceName: 'shot.png', data }] })
        )
      )
    )
    expect(
      Buffer.from(files[`${TRACE_ZIP_ENTRIES.resourcesDir}/shot.png`]!).equals(
        data
      )
    ).toBe(true)
  })

  it('emits an empty network entry rather than omitting it', async () => {
    // The reader matches network streams by suffix and tolerates an empty body;
    // omitting the entry entirely would be a format change.
    const entries = await entriesOf(inputs({ networkNdjson: Buffer.alloc(0) }))
    expect(entries).toContain(TRACE_ZIP_ENTRIES.network)
  })
})

describe('buildTraceZip resource names', () => {
  it('writes a resource two producers named alike once', async () => {
    const data = Buffer.from('same bytes')
    const zip = await buildTraceZip(
      inputs({
        resources: [
          { resourceName: 'abc123', data },
          { resourceName: 'abc123', data }
        ]
      })
    )
    // Each entry's name appears in its local header and in the central directory.
    const name = Buffer.from(`${TRACE_ZIP_ENTRIES.resourcesDir}/abc123`)
    let count = 0
    for (
      let at = zip.indexOf(name);
      at !== -1;
      at = zip.indexOf(name, at + 1)
    ) {
      count++
    }
    expect(count).toBe(2)
  })
})

describe('writeTraceZipFile', () => {
  let dir: string
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trace-zip-'))
  })
  afterEach(() => fs.rm(dir, { recursive: true, force: true }))

  it('writes the archive buildTraceZip returns, and nothing beside it', async () => {
    const input = inputs({
      transcriptMd: '# Run é\n',
      resources: [
        { resourceName: 'a.jpeg', data: Buffer.from([0xff, 0xd8, 0, 1]) },
        { resourceName: 'empty.txt', data: Buffer.alloc(0) }
      ]
    })
    await writeTraceZipFile(input, path.join(dir, 'trace.zip'))
    expect(await fs.readdir(dir)).toEqual(['trace.zip'])
    const written = await fs.readFile(path.join(dir, 'trace.zip'))
    expect(unzipSync(new Uint8Array(written))).toEqual(
      unzipSync(new Uint8Array(await buildTraceZip(input)))
    )
  })

  it('reads each resource once, only a few entries before it is written', async () => {
    const count = 30
    const size = 200_000
    const read: number[] = []
    const written: number[] = []
    // The first entries are read before the file is there.
    const writtenSize = () =>
      readdirSync(dir).reduce(
        (sum, name) => sum + statSync(path.join(dir, name)).size,
        0
      )
    const resources = Array.from({ length: count }, (_, i) => ({
      resourceName: `${i}.bin`,
      get data() {
        read.push(i)
        written.push(writtenSize())
        return randomBytes(size)
      }
    }))
    await writeTraceZipFile(inputs({ resources }), path.join(dir, 'trace.zip'))
    expect(read).toEqual(resources.map((_, i) => i))
    // One more than is compressed at once may sit in the file's write buffer.
    expect(written[count - 1]).toBeGreaterThan(
      (count - ENTRIES_AHEAD - 2) * size
    )
  })

  it('leaves one whole archive when two runs write the same path at once', async () => {
    const zipPath = path.join(dir, 'trace.zip')
    const run = (name: string) =>
      inputs({
        resources: Array.from({ length: 20 }, (_, i) => ({
          resourceName: `${name}-${i}.bin`,
          data: randomBytes(100_000)
        }))
      })

    await Promise.all([
      writeTraceZipFile(run('a'), zipPath),
      writeTraceZipFile(run('b'), zipPath)
    ])

    const entries = Object.keys(unzipSync(await fs.readFile(zipPath)))
    const kept = entries.filter((entry) => entry.startsWith('resources/'))
    expect(kept).toHaveLength(20)
    expect(new Set(kept.map((entry) => entry[10])).size).toBe(1)
    expect(await fs.readdir(dir)).toEqual(['trace.zip'])
  })

  it('leaves the earlier archive and no partial one when resources cannot be read', async () => {
    const zipPath = path.join(dir, 'trace.zip')
    await fs.writeFile(zipPath, 'earlier')
    // Both fail while the large one before them is still being compressed.
    const large = { resourceName: 'large.bin', data: randomBytes(2_000_000) }
    const broken = ['gone.jpeg', 'gone-too.jpeg'].map((resourceName) => ({
      resourceName,
      get data(): Buffer {
        throw new Error('unreadable')
      }
    }))
    await expect(
      writeTraceZipFile(inputs({ resources: [large, ...broken] }), zipPath)
    ).rejects.toThrow('unreadable')
    expect(await fs.readdir(dir)).toEqual(['trace.zip'])
    expect(await fs.readFile(zipPath, 'utf8')).toBe('earlier')
  })
})
