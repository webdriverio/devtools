import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  finalizeTraceExport,
  flushRangeTrace,
  recordSliceBoundary,
  releaseWrittenSlices,
  SessionCapturerBase,
  type SpecRange,
  type TraceCapturer,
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

/** One session's capture state, laid out the way an adapter holds it. */
function makeRun(release: boolean) {
  const capturer = new Capturer()
  const run = {
    capturer,
    ranges: [] as SpecRange[],
    flushed: new Set<string>(),
    snapshots: [] as ActionSnapshot[],
    frames: [] as ScreencastFrame[],
    pending: [] as Promise<unknown>[],
    // Without `releaseBefore` the export frees nothing: the same arrays, read as before.
    exported: (release
      ? capturer
      : {
          get mutations() {
            return capturer.mutations
          },
          get traceLogs() {
            return capturer.traceLogs
          },
          get consoleLogs() {
            return capturer.consoleLogs
          },
          get networkRequests() {
            return capturer.networkRequests
          },
          get commandsLog() {
            return capturer.commandsLog
          },
          sources: capturer.sources,
          metadata: capturer.metadata
        }) as TraceCapturer
  }
  return run
}

type Run = ReturnType<typeof makeRun>

/** A test that opens its slice, then logs two commands with their captures at `t`. */
function runTest(run: Run, uid: string, t: number): SpecRange {
  recordSliceBoundary(
    {
      specRanges: run.ranges,
      flushedSpecs: run.flushed,
      capturer: run.capturer,
      pendingCaptures: run.pending
    },
    'test',
    'login.spec.js',
    uid
  )
  for (const offset of [0, 100]) {
    run.capturer.commandsLog.push({
      command: 'click',
      args: [`#${uid}-${offset}`],
      startTime: t + offset,
      timestamp: t + offset + 50
    })
    run.snapshots.push({
      command: 'click',
      timestamp: t + offset + 50,
      url: `https://x/${uid}`
    })
    run.frames.push({ data: `${uid}-${offset}`, timestamp: t + offset + 10 })
    run.pending.push(Promise.resolve())
  }
  run.capturer.consoleLogs.push({
    type: 'log',
    args: [uid],
    timestamp: t + 20,
    source: 'browser'
  })
  run.capturer.recordNetworkRequests([
    {
      id: uid,
      url: `https://x/${uid}`,
      method: 'GET',
      type: 'fetch',
      timestamp: t + 30,
      startTime: t + 30
    }
  ])
  run.capturer.mutations.push({
    type: 'attributes',
    target: uid,
    addedNodes: [],
    removedNodes: [],
    timestamp: t + 40
  })
  return run.ranges[run.ranges.length - 1]!
}

function context(run: Run, outputDir: string): TraceExportContext {
  return {
    mode: 'trace',
    granularity: 'test',
    format: 'ndjson-directory',
    capturer: run.exported,
    actionSnapshots: run.snapshots,
    screencastFrames: [...run.frames],
    accumulatedFrames: run.frames,
    sessionId: 'session-1',
    testMetadata: new Map(),
    ranges: run.ranges,
    flushed: run.flushed,
    resolveOutputDir: () => outputDir,
    awaitPending: [...run.pending],
    pendingCaptures: run.pending
  }
}

/** Every file each written slice holds, keyed by its path under the output dir. */
async function writtenFiles(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  for (const entry of await fs.readdir(dir, {
    recursive: true,
    withFileTypes: true
  })) {
    if (entry.isFile()) {
      const full = path.join(entry.parentPath, entry.name)
      files[path.relative(dir, full)] = await fs.readFile(full, 'utf8')
    }
  }
  return files
}

/** Three tests flushed as each ends. The last opens before the second's flush
 *  finishes, as an unawaited Nightwatch or cucumber flush lets it, so its
 *  indices are recorded before the release they must be shifted by. */
async function threeTests(run: Run, outputDir: string): Promise<void> {
  runTest(run, 'a', 1000)
  await flushRangeTrace(context(run, outputDir), run.ranges[0]!)
  runTest(run, 'b', 2000)
  runTest(run, 'c', 3000)
  await flushRangeTrace(context(run, outputDir), run.ranges[1]!)
  await finalizeTraceExport(context(run, outputDir))
}

let tmp: string
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'slice-release-'))
})
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

describe('releaseWrittenSlices', () => {
  it('writes the same slices as a run that frees nothing', async () => {
    const kept = makeRun(false)
    const freed = makeRun(true)
    await threeTests(kept, path.join(tmp, 'kept'))
    await threeTests(freed, path.join(tmp, 'freed'))

    const keptFiles = await writtenFiles(path.join(tmp, 'kept'))
    expect(Object.keys(keptFiles)).not.toHaveLength(0)
    expect(await writtenFiles(path.join(tmp, 'freed'))).toEqual(keptFiles)
    expect(kept.capturer.commandsLog).toHaveLength(6)
  })

  it("frees a written test's captures once the next test is written", async () => {
    const run = makeRun(true)
    runTest(run, 'a', 1000)
    await flushRangeTrace(context(run, tmp), run.ranges[0]!)
    // The test just written stays whole: its video and Allure attach still read it.
    expect(run.capturer.commandsLog).toHaveLength(2)

    // Between the tests, where the next test's video can already begin.
    run.frames.push({ data: 'between', timestamp: 1500 })
    const b = runTest(run, 'b', 2000)
    await flushRangeTrace(context(run, tmp), b)

    expect(run.capturer.commandsLog.map((c) => c.args[0])).toEqual([
      '#b-0',
      '#b-100'
    ])
    expect(run.capturer.consoleLogs.map((c) => c.args[0])).toEqual(['b'])
    expect(run.capturer.networkRequests.map((r) => r.id)).toEqual(['b'])
    expect(run.capturer.mutations.map((m) => m.target)).toEqual(['b'])
    // Captures go up to the last freed command, which keeps the one stamped at it.
    expect(run.snapshots.map((s) => s.timestamp)).toEqual([1150, 2050, 2150])
    expect(run.frames.map((f) => f.data)).toEqual(['between', 'b-0', 'b-100'])
    expect(run.pending).toHaveLength(2)
    expect(b).toMatchObject({
      commandStartIdx: 0,
      consoleStartIdx: 0,
      networkStartIdx: 0,
      mutationStartIdx: 0,
      captureStartIdx: 0
    })
    expect(run.capturer.released).toEqual({
      commands: 2,
      console: 1,
      network: 1
    })
  })

  it('keeps an earlier slice whose write has not finished', async () => {
    const run = makeRun(true)
    runTest(run, 'a', 1000)
    runTest(run, 'b', 2000)
    runTest(run, 'c', 3000)
    run.ranges[1]!.written = true
    run.flushed.add(run.ranges[1]!.key)

    releaseWrittenSlices({
      ranges: run.ranges,
      capturer: run.capturer,
      actionSnapshots: run.snapshots,
      accumulatedFrames: run.frames,
      pendingCaptures: run.pending
    })

    expect(run.capturer.commandsLog).toHaveLength(6)
    expect(run.snapshots).toHaveLength(6)
    expect(run.frames).toHaveLength(6)
  })

  it('frees nothing when the capturer cannot fix its own indices', async () => {
    const run = makeRun(false)
    runTest(run, 'a', 1000)
    await flushRangeTrace(context(run, tmp), run.ranges[0]!)
    runTest(run, 'b', 2000)
    await flushRangeTrace(context(run, tmp), run.ranges[1]!)

    expect(run.capturer.commandsLog).toHaveLength(4)
    expect(run.snapshots).toHaveLength(4)
    expect(run.ranges[1]!.commandStartIdx).toBe(2)
  })
})
