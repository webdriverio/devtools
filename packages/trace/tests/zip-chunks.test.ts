import { randomBytes } from 'node:crypto'
import { buffer } from 'node:stream/consumers'
import { crc32 } from 'node:zlib'
import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import {
  directoryRecord,
  endRecords,
  zipChunks
} from '@wdio/devtools-trace/zip-chunks'
import { bytesZipSource, openZip } from '@wdio/devtools-trace/zip-index'

const named = (resourceName: string, data: Buffer) => ({ resourceName, data })

describe('zipChunks', () => {
  it('keeps the order of its entries when a later one compresses first', async () => {
    const entries = [
      named('large.bin', randomBytes(3_000_000)),
      ...Array.from({ length: 20 }, (_, i) =>
        named(`${i}.txt`, Buffer.from([i]))
      )
    ]
    const zip = await buffer(zipChunks(entries))
    const offsets = entries.map(({ resourceName }) => zip.indexOf(resourceName))
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b))
    const { names } = await openZip(bytesZipSource(zip))
    expect([...names]).toEqual(entries.map((entry) => entry.resourceName))
  })

  it('writes entries both readers return whole, with the checksum of the original bytes', async () => {
    const shot = randomBytes(100_000)
    const zip = await buffer(
      zipChunks([
        named('résumé.txt', Buffer.from('é'.repeat(5000))),
        named('empty', Buffer.alloc(0)),
        named('shot.png', shot)
      ])
    )
    const index = await openZip(bytesZipSource(zip))
    const files = unzipSync(zip)
    expect(Object.keys(files)).toEqual(['résumé.txt', 'empty', 'shot.png'])
    for (const [name, data] of Object.entries(files)) {
      expect(Buffer.from(await index.read(name)).equals(data)).toBe(true)
    }
    expect(Buffer.from(files['shot.png']!).equals(shot)).toBe(true)
    const record = zip.lastIndexOf('shot.png') - 46
    expect(zip.readUInt32LE(record + 16)).toBe(crc32(shot))
  })

  it('writes more entries than a plain zip can count', async () => {
    const data = Buffer.from('x')
    const count = 65_540
    const zip = await buffer(
      zipChunks(Array.from({ length: count }, (_, i) => named(`${i}`, data)))
    )
    const { names, read } = await openZip(bytesZipSource(zip))
    expect(names.size).toBe(count)
    expect(Buffer.from(await read(`${count - 1}`)).toString()).toBe('x')
    // Seconds of work on a busy machine.
  }, 60_000)

  it('points at an entry that starts past 4 GB', async () => {
    const start = 5 * 1024 ** 3
    const text = Buffer.from('far away')
    const [header, data] = await Array.fromAsync(
      zipChunks([named('far.txt', text)])
    )
    const packed = {
      name: Buffer.from('far.txt'),
      crc: crc32(text),
      size: text.byteLength,
      data: data!
    }
    const directory = directoryRecord(packed, 0, start)
    const directoryStart = start + header!.byteLength + data!.byteLength
    const tail = Buffer.concat([
      header!,
      data!,
      directory,
      endRecords(1, directory.byteLength, directoryStart)
    ])
    const index = await openZip({
      size: start + tail.byteLength,
      read: async (offset, length) => {
        // Reads before the entry fall in the 5 GB this archive leaves out.
        const gap = Buffer.alloc(Math.max(start - offset, 0))
        const from = Math.max(offset - start, 0)
        return Buffer.concat([gap, tail.subarray(from)]).subarray(0, length)
      }
    })
    expect(Buffer.from(await index.read('far.txt')).toString()).toBe('far away')
  })
})
