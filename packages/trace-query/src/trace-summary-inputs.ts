import fs from 'node:fs/promises'
import path from 'node:path'
import { URL_SCHEME } from './constants.js'
import {
  readManifests,
  traceInFolder,
  zipsUnder,
  type FolderTrace
} from './output-folder.js'
import type { SummaryInput } from './trace-summary-types.js'

export interface FoundTraces {
  /** The real path given. */
  location: string
  /** The real folder every trace must resolve inside: the folder given, or a zip's own folder. */
  root: string
  traces: SummaryInput[]
  /** Zips and manifests left out without being read, and why. */
  skipped: { location: string; error: string }[]
  notFailedTests: number
}

const SYMLINK_SKIPPED =
  'It is a symbolic link, which a folder is not read through; give the zip it points to'

async function inFolder(real: string): Promise<FoundTraces> {
  const { manifests, unreadable } = await readManifests(real)
  const skipped = unreadable.map(({ file, reason }) => ({
    location: file,
    error: reason
  }))
  const found = { location: real, root: real, notFailedTests: 0 }
  if (manifests.length === 0) {
    const symlinks: string[] = []
    const zips = await zipsUnder(real, symlinks)
    return {
      ...found,
      traces: zips.map((zip) => ({ location: zip })),
      skipped: [
        ...symlinks.map((location) => ({ location, error: SYMLINK_SKIPPED })),
        ...skipped
      ]
    }
  }
  const tests = manifests.flatMap(({ sessionId, tests }) =>
    tests.map(({ uid, specFile, state, title }) => ({
      state,
      input: { location: real, target: { uid, specFile, sessionId }, title }
    }))
  )
  const failed = tests.filter(({ state }) => state === 'failed')
  return {
    ...found,
    traces: failed.map(({ input }) => input),
    skipped,
    notFailedTests: tests.length - failed.length
  }
}

/** The traces to summarize for a path: a zip itself; in a folder with artifacts manifests, each failed test they list; in a folder without, every zip under it. */
export async function tracesToSummarize(
  given: string,
  cwd: string
): Promise<FoundTraces> {
  if (URL_SCHEME.test(given)) {
    throw new Error(
      'wdio-trace-summary reads local files only, so it makes no network request; download the trace first'
    )
  }
  const real = await fs.realpath(path.resolve(cwd, given))
  if ((await fs.stat(real)).isDirectory()) {
    return inFolder(real)
  }
  return {
    location: real,
    root: path.dirname(real),
    traces: [{ location: real }],
    skipped: [],
    notFailedTests: 0
  }
}

/** The real path of the zip an input opens, and the manifest's test it opens it for, found without opening it, so a zip several tests share is read once. */
export async function zipOf(
  input: SummaryInput,
  root: string
): Promise<FolderTrace> {
  if (!input.target) {
    return { zipPath: await fs.realpath(input.location) }
  }
  try {
    return await traceInFolder(input.location, input.target, [root])
  } catch (error) {
    const { message } = error as Error
    const named =
      input.title === undefined
        ? message
        : message.replaceAll(`"${input.title}"`, `test ${input.target.uid}`)
    throw new Error(named, { cause: error })
  }
}
