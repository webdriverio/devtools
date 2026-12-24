// Writes a zip as a stream of chunks, holding only the few entries being compressed.

import { promisify } from 'node:util'
import { crc32, deflateRaw } from 'node:zlib'
import type { TraceZipResource } from './trace-zip-writer.js'
import {
  CENTRAL_HEADER_SIZE,
  EOCD_SIZE,
  LOCAL_HEADER_SIZE,
  METHOD_DEFLATE,
  SIG,
  U16_MAX,
  U32_MAX,
  UTF8_NAME_FLAG,
  ZIP64_EOCD_SIZE,
  ZIP64_EXTRA_ID,
  ZIP64_LOCATOR_SIZE
} from './zip-format.js'

/** Entries compressed at once: enough to keep zlib's four default threads busy, few enough to hold little. */
export const ENTRIES_AHEAD = 8
/** One output buffer for most entries; zlib's 16 KB default hands a screenshot back to the pool several times. */
const DEFLATE_CHUNK_BYTES = 64 * 1024
const VERSION_DEFLATE = 20
const VERSION_ZIP64 = 45
const MADE_BY_UNIX = 3 << 8
/** A regular file, rw-rw-r--, in the high half where unix tools read the mode. */
const FILE_ATTRIBUTES = 0o100664 * 0x10000

const deflate = promisify(deflateRaw)

interface PackedEntry {
  name: Buffer
  crc: number
  size: number
  data: Buffer
}

async function pack(entry: TraceZipResource): Promise<PackedEntry> {
  const { data } = entry
  return {
    name: Buffer.from(entry.resourceName, 'utf8'),
    crc: crc32(data),
    size: data.byteLength,
    data: await deflate(data, { chunkSize: DEFLATE_CHUNK_BYTES })
  }
}

/** The entries in their order, each compressed while those before it are written. */
async function* packAhead(
  entries: readonly TraceZipResource[]
): AsyncGenerator<PackedEntry> {
  const ahead: Promise<PackedEntry>[] = []
  for (const entry of entries) {
    const packed = pack(entry)
    // Awaited in turn below; until then a failure must not count as unhandled.
    packed.catch(() => {})
    ahead.push(packed)
    if (ahead.length === ENTRIES_AHEAD) {
      yield await ahead.shift()!
    }
  }
  for (const packed of ahead) {
    yield await packed
  }
}

/** The local time as zip stores it: the date in the high half, two-second steps in the low one. */
function dosDateTime(at: Date): number {
  const date =
    ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()
  const time =
    (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1)
  return date * 0x10000 + time
}

/** The fields a local header and a directory record share, version to extra length. */
function commonFields(entry: PackedEntry, modified: number): Buffer {
  const fields = Buffer.alloc(26)
  fields.writeUInt16LE(VERSION_DEFLATE, 0)
  fields.writeUInt16LE(UTF8_NAME_FLAG, 2)
  fields.writeUInt16LE(METHOD_DEFLATE, 4)
  fields.writeUInt32LE(modified, 6)
  fields.writeUInt32LE(entry.crc, 10)
  fields.writeUInt32LE(entry.data.byteLength, 14)
  fields.writeUInt32LE(entry.size, 18)
  fields.writeUInt16LE(entry.name.byteLength, 22)
  return fields
}

function localHeader(entry: PackedEntry, modified: number): Buffer {
  const header = Buffer.alloc(LOCAL_HEADER_SIZE)
  header.writeUInt32LE(SIG.local, 0)
  commonFields(entry, modified).copy(header, 4)
  return Buffer.concat([header, entry.name])
}

/** An entry's directory record; past 4 GB its offset moves to a zip64 extra field. */
export function directoryRecord(
  entry: PackedEntry,
  modified: number,
  offset: number
): Buffer {
  const record = Buffer.alloc(CENTRAL_HEADER_SIZE)
  record.writeUInt32LE(SIG.central, 0)
  record.writeUInt16LE(MADE_BY_UNIX | VERSION_ZIP64, 4)
  commonFields(entry, modified).copy(record, 6)
  record.writeUInt32LE(FILE_ATTRIBUTES, 38)
  record.writeUInt32LE(Math.min(offset, U32_MAX), 42)
  if (offset < U32_MAX) {
    return Buffer.concat([record, entry.name])
  }
  const extra = Buffer.alloc(12)
  extra.writeUInt16LE(ZIP64_EXTRA_ID, 0)
  extra.writeUInt16LE(8, 2)
  extra.writeBigUInt64LE(BigInt(offset), 4)
  record.writeUInt16LE(VERSION_ZIP64, 6)
  record.writeUInt16LE(extra.byteLength, 30)
  return Buffer.concat([record, entry.name, extra])
}

function zip64End(count: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(ZIP64_EOCD_SIZE + ZIP64_LOCATOR_SIZE)
  end.writeUInt32LE(SIG.zip64Eocd, 0)
  // The record's own length, without this field and the signature.
  end.writeBigUInt64LE(BigInt(ZIP64_EOCD_SIZE - 12), 4)
  end.writeUInt16LE(MADE_BY_UNIX | VERSION_ZIP64, 12)
  end.writeUInt16LE(VERSION_ZIP64, 14)
  end.writeBigUInt64LE(BigInt(count), 24)
  end.writeBigUInt64LE(BigInt(count), 32)
  end.writeBigUInt64LE(BigInt(size), 40)
  end.writeBigUInt64LE(BigInt(offset), 48)
  end.writeUInt32LE(SIG.zip64Locator, ZIP64_EOCD_SIZE)
  end.writeBigUInt64LE(BigInt(offset + size), ZIP64_EOCD_SIZE + 8)
  end.writeUInt32LE(1, ZIP64_EOCD_SIZE + 16)
  return end
}

/** What closes the archive, given its directory's entry count, size and offset. */
export function endRecords(
  count: number,
  size: number,
  offset: number
): Buffer {
  const end = Buffer.alloc(EOCD_SIZE)
  end.writeUInt32LE(SIG.eocd, 0)
  end.writeUInt16LE(Math.min(count, U16_MAX), 8)
  end.writeUInt16LE(Math.min(count, U16_MAX), 10)
  end.writeUInt32LE(Math.min(size, U32_MAX), 12)
  end.writeUInt32LE(Math.min(offset, U32_MAX), 16)
  return count >= U16_MAX || size >= U32_MAX || offset >= U32_MAX
    ? Buffer.concat([zip64End(count, size, offset), end])
    : end
}

/** The archive, chunk by chunk. An entry's bytes are read a few entries before its turn and let go once written. */
export async function* zipChunks(
  entries: readonly TraceZipResource[]
): AsyncGenerator<Buffer> {
  const modified = dosDateTime(new Date())
  const records: Buffer[] = []
  let offset = 0
  for await (const entry of packAhead(entries)) {
    const header = localHeader(entry, modified)
    yield header
    yield entry.data
    records.push(directoryRecord(entry, modified, offset))
    offset += header.byteLength + entry.data.byteLength
  }
  const directory = Buffer.concat(records)
  yield directory
  yield endRecords(records.length, directory.byteLength, offset)
}
