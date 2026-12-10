import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import {
  TRACE_ZIP_ENTRIES,
  type CommandLog,
  type OrderEvent
} from '@wdio/devtools-shared'

import { writeTraceZip, type TraceCapturer } from '../src/trace-exporter.js'
import { parseTraceZip } from '../src/trace-reader.js'

const DOC = 1_700_000_000_000

const EVENTS: OrderEvent[] = [
  {
    doc: DOC,
    seq: 1,
    t: 40,
    kind: 'answer',
    method: 'GET',
    url: 'http://127.0.0.1:4570/settings',
    call: 0
  },
  {
    doc: DOC,
    seq: 2,
    t: 55,
    kind: 'answer',
    method: 'GET',
    url: 'http://127.0.0.1:4570/user',
    call: 0
  },
  { doc: DOC, seq: 3, t: 60, kind: 'timer', timer: 4, delay: 0, repeat: false },
  {
    doc: DOC,
    seq: 4,
    t: 90,
    kind: 'input',
    input: 'click',
    target: 'button#go'
  }
]

function command(
  name: string,
  args: unknown[],
  at: number,
  pageSeq?: CommandLog['pageSeq']
): CommandLog {
  return {
    command: name,
    args,
    timestamp: at + 5,
    startTime: at,
    ...(pageSeq ? { pageSeq } : {})
  }
}

function capturer(
  orderEvents: OrderEvent[] | undefined,
  commandsLog: CommandLog[]
): TraceCapturer {
  return {
    mutations: [],
    traceLogs: [],
    consoleLogs: [],
    networkRequests: [],
    commandsLog,
    sources: new Map(),
    metadata: { viewport: { width: 800, height: 600 } } as never,
    ...(orderEvents ? { orderEvents } : {})
  }
}

async function writeZip(source: TraceCapturer): Promise<Uint8Array> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trace-order-'))
  const zipPath = await writeTraceZip(source, {
    outputDir: dir,
    sessionId: 's1'
  })
  return new Uint8Array(await fs.readFile(zipPath))
}

const RECORDED = [
  command('url', ['http://127.0.0.1:4570/'], DOC + 10, { doc: DOC, seq: 0 }),
  command('click', ['#go'], DOC + 85, { doc: DOC, seq: 3 })
]

describe('trace.order', () => {
  it('writes the recorded sequence, one event per line, in recorded order', async () => {
    const zip = await writeZip(capturer(EVENTS, RECORDED))
    const lines = strFromU8(unzipSync(zip)[TRACE_ZIP_ENTRIES.order]!)
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(lines).toEqual(EVENTS)
  })

  it('reads the sequence and each command placement back', async () => {
    const data = parseTraceZip(await writeZip(capturer(EVENTS, RECORDED)))
    expect(data.trace.orderEvents).toEqual(EVENTS)
    expect(data.trace.commands.map((c) => [c.command, c.pageSeq])).toEqual([
      ['url', { doc: DOC, seq: 0 }],
      ['click', { doc: DOC, seq: 3 }]
    ])
  })

  it('writes no entry and no placement when the run recorded no order', async () => {
    const plain = RECORDED.map(({ pageSeq: _unused, ...rest }) => rest)
    for (const events of [undefined, []]) {
      const zip = await writeZip(capturer(events, plain))
      const entries = unzipSync(zip)
      expect(Object.keys(entries)).not.toContain(TRACE_ZIP_ENTRIES.order)
      expect(strFromU8(entries[TRACE_ZIP_ENTRIES.trace]!)).not.toContain(
        'pageSeq'
      )
      const data = parseTraceZip(zip)
      expect(data.trace).not.toHaveProperty('orderEvents')
      expect(data.trace.commands.every((c) => c.pageSeq === undefined)).toBe(
        true
      )
    }
  })

  it('writes the same entry into an ndjson directory', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'trace-order-dir-'))
    const out = await writeTraceZip(capturer(EVENTS, RECORDED), {
      outputDir: dir,
      sessionId: 's1',
      format: 'ndjson-directory'
    })
    const text = await fs.readFile(
      path.join(out, TRACE_ZIP_ENTRIES.order),
      'utf8'
    )
    expect(
      text
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    ).toEqual(EVENTS)
  })

  it('skips lines it cannot read and keeps the rest', async () => {
    const entries = unzipSync(await writeZip(capturer(EVENTS, RECORDED)))
    entries[TRACE_ZIP_ENTRIES.order] = strToU8(
      [
        JSON.stringify(EVENTS[0]),
        '{not json',
        JSON.stringify({ ...EVENTS[1], kind: 'message' }),
        JSON.stringify({ ...EVENTS[2], seq: 'three' }),
        JSON.stringify(EVENTS[3])
      ].join('\n')
    )
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const data = parseTraceZip(zipSync(entries))
    expect(data.trace.orderEvents).toEqual([EVENTS[0], EVENTS[3]])
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]![0]).toMatch(
      /^trace\.order: skipped 3 of 5 lines .*first, line 2: /
    )
    warn.mockRestore()
  })

  it('warns about nothing when every line reads', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    parseTraceZip(await writeZip(capturer(EVENTS, RECORDED)))
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('drops a placement that is not a page position', async () => {
    const entries = unzipSync(await writeZip(capturer(EVENTS, RECORDED)))
    const stream = strFromU8(entries[TRACE_ZIP_ENTRIES.trace]!).replace(
      '"pageSeq":{"doc":1700000000000,"seq":3}',
      '"pageSeq":{"doc":"x","seq":-1}'
    )
    entries[TRACE_ZIP_ENTRIES.trace] = strToU8(stream)
    const data = parseTraceZip(zipSync(entries))
    expect(data.trace.commands.map((c) => c.pageSeq)).toEqual([
      { doc: DOC, seq: 0 },
      undefined
    ])
  })
})
