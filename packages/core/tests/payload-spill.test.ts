import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  configureSecretRedaction,
  finalizeTraceExport,
  MIN_SPILL_LENGTH,
  PayloadSpill,
  SessionCapturerBase,
  startPayloadSpill,
  sweepStaleSpills,
  type TraceExportContext
} from '@wdio/devtools-core'
import {
  TraceType,
  type ActionSnapshot,
  type ScreencastFrame
} from '@wdio/devtools-shared'

class Capturer extends SessionCapturerBase {
  constructor() {
    super({})
    this.metadata = {
      type: TraceType.Standalone,
      viewport: {
        width: 800,
        height: 600,
        offsetLeft: 0,
        offsetTop: 0,
        scale: 1
      }
    }
  }

  override sendUpstream(): void {}
}

/** A PNG-looking base64 string long enough to spill, distinct per seed. */
function png(seed: string): string {
  return `iVBORw0KGgo${seed}${'A'.repeat(MIN_SPILL_LENGTH)}`
}

/** One session's captures, with every kind of large string a session trace holds. */
function makeRun() {
  const capturer = new Capturer()
  const snapshots: ActionSnapshot[] = []
  const frames: ScreencastFrame[] = []
  for (const [i, t] of [1000, 2000, 3000].entries()) {
    capturer.commandsLog.push({
      command: 'click',
      args: [`#b${i}`],
      startTime: t,
      timestamp: t + 50,
      result: `résumé ✓ ${'r'.repeat(MIN_SPILL_LENGTH)}${i}`
    })
    snapshots.push({
      command: 'click',
      timestamp: t + 50,
      url: 'https://x/',
      screenshot: png(`s${i}`),
      snapshotText: `- button "b${i}" ${'t'.repeat(MIN_SPILL_LENGTH)}`
    })
    frames.push({ data: png(`f${i}`), timestamp: t + 10 })
    capturer.recordNetworkRequests([
      {
        id: `r${i}`,
        url: `https://x/${i}`,
        method: 'GET',
        type: 'fetch',
        timestamp: t + 30,
        startTime: t + 30,
        responseBody: `{"name":"Zoë ${i}","pad":"${'p'.repeat(MIN_SPILL_LENGTH)}"}`
      }
    ])
  }
  return { capturer, snapshots, frames }
}

type Run = ReturnType<typeof makeRun>

function context(run: Run, outputDir: string): TraceExportContext {
  return {
    mode: 'trace',
    granularity: 'session',
    format: 'ndjson-directory',
    capturer: run.capturer,
    actionSnapshots: run.snapshots,
    screencastFrames: [...run.frames],
    accumulatedFrames: run.frames,
    sessionId: 'session-1',
    testMetadata: new Map(),
    ranges: [],
    flushed: new Set(),
    resolveOutputDir: () => outputDir
  }
}

/** Every written file's bytes, keyed by its path under the output dir. */
function writtenFiles(dir: string): Record<string, string> {
  const files: Record<string, string> = {}
  for (const entry of fs.readdirSync(dir, {
    recursive: true,
    withFileTypes: true
  })) {
    if (entry.isFile()) {
      const full = path.join(entry.parentPath, entry.name)
      files[path.relative(dir, full)] = fs.readFileSync(full).toString('base64')
    }
  }
  return files
}

function isSpilled(item: object, field: string): boolean {
  return typeof Object.getOwnPropertyDescriptor(item, field)?.get === 'function'
}

let tmp: string
const spills: PayloadSpill[] = []
function spillFor(run: Run, outputDir = tmp): PayloadSpill {
  const spill = new PayloadSpill({
    context: () => context(run, outputDir),
    dir: fs.mkdtempSync(path.join(tmp, 'spill-'))
  })
  spills.push(spill)
  return spill
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'payload-spill-'))
})
afterEach(() => {
  spills.splice(0).forEach((spill) => spill.dispose())
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('PayloadSpill', () => {
  it('writes the same session trace as a run that spills nothing', async () => {
    const kept = makeRun()
    const spilled = makeRun()
    spillFor(spilled, path.join(tmp, 'spilled')).spillNow()
    expect(isSpilled(spilled.snapshots[0]!, 'screenshot')).toBe(true)
    expect(isSpilled(spilled.frames[0]!, 'data')).toBe(true)
    expect(
      isSpilled(spilled.capturer.networkRequests[0]!, 'responseBody')
    ).toBe(true)
    expect(isSpilled(spilled.capturer.commandsLog[0]!, 'result')).toBe(true)

    await finalizeTraceExport(context(kept, path.join(tmp, 'kept')))
    await finalizeTraceExport(context(spilled, path.join(tmp, 'spilled')))

    const keptFiles = writtenFiles(path.join(tmp, 'kept'))
    expect(Object.keys(keptFiles).length).toBeGreaterThan(5)
    expect(writtenFiles(path.join(tmp, 'spilled'))).toEqual(keptFiles)
  })

  it('writes the same trace with a secret in every snapshot', async () => {
    const secret = 'hunter2pass'
    const runs = { kept: makeRun(), spilled: makeRun() }
    for (const { snapshots } of Object.values(runs)) {
      for (const snap of snapshots) {
        snap.url = `https://x/?p=${secret}`
        snap.snapshotText += secret
      }
    }
    spillFor(runs.spilled, path.join(tmp, 'spilled')).spillNow()
    configureSecretRedaction({ secrets: [secret] })
    try {
      await finalizeTraceExport(context(runs.kept, path.join(tmp, 'kept')))
      await finalizeTraceExport(
        context(runs.spilled, path.join(tmp, 'spilled'))
      )
    } finally {
      configureSecretRedaction({})
    }
    const files = writtenFiles(path.join(tmp, 'spilled'))
    expect(files).toEqual(writtenFiles(path.join(tmp, 'kept')))
    const text = Object.values(files).map((file) =>
      Buffer.from(file, 'base64').toString()
    )
    expect(text.filter((file) => file.includes(secret))).toEqual([])
  })

  it('reads back the exact string each field held, non-ASCII included', () => {
    const run = makeRun()
    const before = JSON.stringify([
      run.snapshots,
      run.frames,
      run.capturer.networkRequests
    ])
    spillFor(run).spillNow()

    expect(
      JSON.stringify([run.snapshots, run.frames, run.capturer.networkRequests])
    ).toBe(before)
    expect(Object.keys(run.snapshots[0]!)).toEqual([
      'command',
      'timestamp',
      'url',
      'screenshot',
      'snapshotText'
    ])
  })

  // The files are captures before redaction, and a killed process leaves them behind.
  it('writes nothing readable, for the user alone', () => {
    const run = makeRun()
    const spill = spillFor(run)
    spill.spillNow()

    for (const name of fs.readdirSync(spill.dir)) {
      const file = path.join(spill.dir, name)
      const content = fs.readFileSync(file)
      expect(content.includes('A'.repeat(32))).toBe(false)
      expect(content.includes('pppppppp')).toBe(false)
      if (process.platform !== 'win32') {
        expect(fs.statSync(file).mode & 0o777).toBe(0o600)
      }
    }
  })

  it('reads a file that was changed as missing', () => {
    const run = makeRun()
    const spill = spillFor(run)
    spill.spillNow()
    for (const name of fs.readdirSync(spill.dir)) {
      fs.appendFileSync(path.join(spill.dir, name), 'x')
    }

    expect(run.snapshots[0]!.screenshot).toBeUndefined()
  })

  it('leaves short and malformed strings in memory', () => {
    const run = makeRun()
    run.snapshots[0]!.screenshot = 'iVBORw0KGgoshort'
    run.snapshots[1]!.snapshotText = `\uD800${'x'.repeat(MIN_SPILL_LENGTH)}`
    spillFor(run).spillNow()

    expect(isSpilled(run.snapshots[0]!, 'screenshot')).toBe(false)
    expect(isSpilled(run.snapshots[1]!, 'snapshotText')).toBe(false)
    expect(run.snapshots[1]!.snapshotText!.charCodeAt(0)).toBe(0xd800)
  })

  it('spills a value assigned after the spill, and keeps a short one in memory', () => {
    const run = makeRun()
    const spill = spillFor(run)
    spill.spillNow()
    const snap = run.snapshots[0]!

    snap.screenshot = png('later')
    expect(snap.screenshot).toBe(png('later'))
    expect(isSpilled(snap, 'screenshot')).toBe(true)
    expect(fs.readdirSync(spill.dir)).toHaveLength(15)
    snap.screenshot = undefined
    expect(snap.screenshot).toBeUndefined()
    snap.screenshot = 'tiny'
    expect(snap.screenshot).toBe('tiny')
  })

  it('stores identical content once, a spread copy included', () => {
    const run = makeRun()
    run.frames.push({ data: run.frames[0]!.data, timestamp: 9000 })
    const spill = spillFor(run)
    spill.spillNow()
    const files = fs.readdirSync(spill.dir).length

    const copy = { ...run.snapshots[0]! }
    expect(isSpilled(copy, 'screenshot')).toBe(false)
    run.snapshots.push(copy)
    spill.spillNow()

    expect(isSpilled(copy, 'screenshot')).toBe(true)
    expect(fs.readdirSync(spill.dir)).toHaveLength(files)
    // 3 snapshots x 2 fields, 3 frames, 3 bodies, 3 command results; the repeated frame adds none.
    expect(files).toBe(15)
  })

  it('deletes a file once no field holds it', () => {
    const run = makeRun()
    run.frames.push({ data: run.frames[0]!.data, timestamp: 9000 })
    const spill = spillFor(run)
    spill.spillNow()
    const shared = fs.readdirSync(spill.dir).length

    // The repeated frame still holds the first frame's file.
    run.frames[0]!.data = png('replaced')
    expect(fs.readdirSync(spill.dir)).toHaveLength(shared + 1)
    run.frames[3]!.data = 'short'
    expect(fs.readdirSync(spill.dir)).toHaveLength(shared)

    run.snapshots[0]!.screenshot = undefined
    expect(fs.readdirSync(spill.dir)).toHaveLength(shared - 1)
  })

  it('deletes the file of a capture the run dropped', async () => {
    v8.setFlagsFromString('--expose-gc')
    const gc = vm.runInNewContext('gc') as () => void
    const run = makeRun()
    const spill = spillFor(run)
    spill.spillNow()
    const before = fs.readdirSync(spill.dir).length
    run.frames.splice(0)

    await vi.waitFor(() => {
      gc()
      expect(fs.readdirSync(spill.dir)).toHaveLength(before - 3)
    })
  })

  it('leaves the run alone when a file or the folder cannot be deleted', () => {
    const run = makeRun()
    const spill = spillFor(run)
    spill.spillNow()
    const refused = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    })
    try {
      run.snapshots[0]!.screenshot = 'short'
      expect(run.snapshots[0]!.screenshot).toBe('short')
      expect(() => spill.dispose()).not.toThrow()
      expect(refused).toHaveBeenCalledTimes(2)
    } finally {
      refused.mockRestore()
    }
  })

  it('keeps everything in memory once the disk refuses a write', () => {
    const run = makeRun()
    const warn = vi.fn()
    const spill = new PayloadSpill({
      context: () => context(run, tmp),
      dir: path.join(tmp, 'missing', 'dir'),
      log: warn
    })
    spills.push(spill)
    spill.spillNow()
    spill.spillNow()

    expect(isSpilled(run.snapshots[0]!, 'screenshot')).toBe(false)
    expect(run.snapshots[0]!.screenshot).toBe(png('s0'))
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('removes its folder on dispose', () => {
    const run = makeRun()
    const spill = spillFor(run).start()
    spill.spillNow()
    spill.dispose()

    expect(fs.existsSync(spill.dir)).toBe(false)
  })
})

describe('sweepStaleSpills', () => {
  const host = (name: string) =>
    createHash('sha1').update(name).digest('hex').slice(0, 8)
  const dead = `wdio-devtools-spill-${host(os.hostname())}-2147483646-dead`

  it("removes only the folders of this machine's processes that are gone", () => {
    const own = `wdio-devtools-spill-${host(os.hostname())}`
    const names = [
      dead,
      `${own}-${process.pid}-mine`,
      `${own}-${process.ppid}-parent`,
      `${own}-notapid`,
      `wdio-devtools-spill-${host('another-container')}-2147483646-dead`,
      'something-else-2147483646-'
    ]
    for (const name of names) {
      fs.mkdirSync(path.join(tmp, name))
    }
    sweepStaleSpills(tmp)

    expect(fs.readdirSync(tmp).sort()).toEqual(names.slice(1).sort())
  })

  it('leaves the folder of another user', () => {
    fs.mkdirSync(path.join(tmp, dead))
    const lstat = vi
      .spyOn(fs, 'lstatSync')
      .mockReturnValue({ uid: -1 } as fs.Stats)
    try {
      sweepStaleSpills(tmp)
    } finally {
      lstat.mockRestore()
    }

    expect(fs.readdirSync(tmp)).toEqual(process.getuid ? [dead] : [])
  })
})

describe('startPayloadSpill', () => {
  const context = () => undefined

  it('keeps captures in memory, saying so, without a usable temp folder', () => {
    const log = vi.fn()
    vi.spyOn(os, 'tmpdir').mockReturnValue(path.join(tmp, 'missing'))
    try {
      expect(startPayloadSpill({ mode: 'trace', context, log })).toBeUndefined()
    } finally {
      vi.mocked(os.tmpdir).mockRestore()
    }

    expect(log).toHaveBeenCalledExactlyOnceWith(
      'warn',
      expect.stringContaining('Keeping captures in memory')
    )
  })

  it('spills only a session trace', () => {
    expect(startPayloadSpill({ mode: 'live', context })).toBeUndefined()
    expect(
      startPayloadSpill({ mode: 'trace', granularity: 'test', context })
    ).toBeUndefined()
    expect(
      startPayloadSpill({ mode: 'trace', granularity: 'spec', context })
    ).toBeUndefined()

    for (const granularity of ['session', undefined] as const) {
      const spill = startPayloadSpill({ mode: 'trace', granularity, context })
      expect(spill).toBeInstanceOf(PayloadSpill)
      spill!.dispose()
      expect(fs.existsSync(spill!.dir)).toBe(false)
    }
  })
})
