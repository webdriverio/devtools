// Opens the committed older-writer fixtures, and writes a trace with this checkout's writer for what no fixture holds.

import { readdirSync, readFileSync } from 'node:fs'
import {
  TraceType,
  type ActionSnapshot,
  type CommandLog,
  type ConsoleLog,
  type NetworkRequest,
  type TestMetadataMap,
  type TraceMutation
} from '@wdio/devtools-shared'
import { exportTraceZip } from '@wdio/devtools-trace/trace-exporter'
import { bytesZipSource } from '@wdio/devtools-trace/trace-reader'
import type { TraceFormatManifest } from '../../trace/tests/fixtures/trace-formats/fixture-manifest.js'
import { openTraceSource } from '../src/open-trace.js'
import type { OpenTraceOptions, TraceHandle } from '../src/types.js'

type ReadOptions = Pick<OpenTraceOptions, 'redact' | 'redactPatterns'>

const FIXTURE_DIR = new URL(
  '../../trace/tests/fixtures/trace-formats/',
  import.meta.url
)

export const fixtures = readdirSync(FIXTURE_DIR)
  .filter((name) => name.endsWith('.zip'))
  .map((zipName) => ({
    zipName,
    manifest: JSON.parse(
      readFileSync(
        new URL(zipName.replace(/\.zip$/, '.json'), FIXTURE_DIR),
        'utf8'
      )
    ) as TraceFormatManifest
  }))

export function fixtureBytes(zipName: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(zipName, FIXTURE_DIR)))
}

export function openFixture(
  zipName: string,
  options: ReadOptions = {}
): Promise<TraceHandle> {
  return openTraceSource(bytesZipSource(fixtureBytes(zipName)), options)
}

export interface WrittenRun {
  commands: CommandLog[]
  /** The recorded DOM, as the collector serializes it. */
  mutations?: TraceMutation[]
  consoleLogs?: ConsoleLog[]
  networkRequests?: NetworkRequest[]
  sources?: Record<string, string>
  testMetadata?: TestMetadataMap
  /** Per-action captures, each stamped with the action whose result it is. */
  actionSnapshots?: ActionSnapshot[]
  startTime: number
  /** Chrome unless named. */
  browserName?: string
}

/** A run written to zip bytes by this checkout's writer. */
export async function writtenZip(run: WrittenRun): Promise<Uint8Array> {
  const zip = await exportTraceZip(
    {
      mutations: run.mutations ?? [],
      logs: [],
      consoleLogs: run.consoleLogs ?? [],
      networkRequests: run.networkRequests ?? [],
      commands: run.commands,
      sources: run.sources ?? {},
      actionSnapshots: run.actionSnapshots,
      metadata: {
        type: TraceType.Testrunner,
        sessionId: 'abc12345',
        runner: 'mocha',
        capabilities: { browserName: run.browserName ?? 'chrome' }
      }
    },
    {
      sessionId: 'abc12345',
      wallTimeOverride: run.startTime,
      testMetadata: run.testMetadata
    }
  )
  return new Uint8Array(zip)
}

/** A run written to a zip by this checkout's writer, then opened as a caller would. */
export async function openWritten(
  run: WrittenRun,
  options: ReadOptions = {}
): Promise<TraceHandle> {
  return openTraceSource(bytesZipSource(await writtenZip(run)), options)
}

/** Every page of a listing, from the first to the one without a cursor. */
export function allPages<P extends { nextCursor?: string }>(
  page: (cursor: string | undefined) => P
): P[] {
  const pages = [page(undefined)]
  while (pages[pages.length - 1]!.nextCursor !== undefined) {
    pages.push(page(pages[pages.length - 1]!.nextCursor))
  }
  return pages
}
