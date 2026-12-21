import fs from 'node:fs/promises'
import path from 'node:path'
import { isArtifactsManifestFilename } from '@wdio/devtools-shared'
import {
  parseArtifactsManifest,
  type ParsedManifest,
  type ParsedManifestTest
} from '@wdio/devtools-trace/artifacts-manifest-reader'
import {
  finalAttemptOf,
  sharesTraceArtifact,
  traceArtifactFor
} from '@wdio/devtools-trace/final-attempt-artifacts'
import {
  MAX_FOLDER_DEPTH,
  MAX_FOLDER_ENTRIES,
  MAX_LISTED,
  MAX_MANIFEST_BYTES
} from './constants.js'
import { guardedRealPath } from './local-paths.js'
import type { TraceSelection, TraceTarget } from './types.js'

export interface FolderTrace {
  zipPath: string
  test?: TraceSelection
}

export interface ManifestTest {
  dir: string
  manifest: ParsedManifest
  test: ParsedManifestTest
}

/** A manifest-named file left out, and why, in words that quote nothing it holds. */
export interface UnreadableManifest {
  file: string
  reason: string
}

export interface FolderManifests {
  manifests: ParsedManifest[]
  unreadable: UnreadableManifest[]
}

const MANIFEST_REASON = {
  TOO_LARGE: `larger than the ${MAX_MANIFEST_BYTES}-byte limit for an artifacts manifest`,
  NOT_JSON: 'not valid JSON',
  NOT_MANIFEST: 'not an artifacts manifest this reader reads',
  NOT_READ: 'cannot be read'
} as const

/** Lines for an error message, the first MAX_LISTED of them and a count of the rest. */
export function listed(lines: string[]): string {
  const shown = lines.slice(0, MAX_LISTED).map((line) => `  - ${line}`)
  const more =
    lines.length > MAX_LISTED
      ? [`  - and ${lines.length - MAX_LISTED} more`]
      : []
  return [...shown, ...more].join('\n')
}

function describeTest({ manifest, test }: ManifestTest): string {
  return `${test.uid} (${test.title}, ${test.specFile}, ${test.state ?? 'no outcome'}, session ${manifest.sessionId})`
}

// A manifest that cannot be read, such as one an older run left, is skipped rather than failing the folder.
async function readManifest(
  file: string
): Promise<ParsedManifest | UnreadableManifest> {
  let text: string
  try {
    if ((await fs.stat(file)).size > MAX_MANIFEST_BYTES) {
      return { file, reason: MANIFEST_REASON.TOO_LARGE }
    }
    text = await fs.readFile(file, 'utf8')
  } catch {
    return { file, reason: MANIFEST_REASON.NOT_READ }
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { file, reason: MANIFEST_REASON.NOT_JSON }
  }
  try {
    return parseArtifactsManifest(json, file)
  } catch {
    // The parser's message can quote a version or field the file holds.
    return { file, reason: MANIFEST_REASON.NOT_MANIFEST }
  }
}

// Only regular files: a manifest-named symlink could point anywhere, and only the folder was checked against the roots.
export async function readManifests(dir: string): Promise<FolderManifests> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const read = await Promise.all(
    entries
      .filter(
        (entry) => entry.isFile() && isArtifactsManifestFilename(entry.name)
      )
      .map((entry) => entry.name)
      .sort()
      .map((name) => readManifest(path.join(dir, name)))
  )
  const unreadable = read.filter(
    (entry): entry is UnreadableManifest => 'reason' in entry
  )
  return {
    manifests: read.filter(
      (entry): entry is ParsedManifest => !('reason' in entry)
    ),
    unreadable
  }
}

/** Lines naming the manifests a folder skipped, to end an error message with. */
export function skippedNote(unreadable: readonly UnreadableManifest[]): string {
  return unreadable
    .map(({ file, reason }) => `\nSkipped ${path.basename(file)}: ${reason}`)
    .join('')
}

/** Every test the folder's readable artifacts manifests record, in manifest order, undefined when it holds none, and the manifests it skipped. */
export async function manifestTestsIn(dir: string): Promise<{
  tests: ManifestTest[] | undefined
  unreadable: UnreadableManifest[]
}> {
  const { manifests, unreadable } = await readManifests(dir)
  const tests = manifests.length
    ? manifests.flatMap((manifest) =>
        manifest.tests.map((test) => ({ dir, manifest, test }))
      )
    : undefined
  return { tests, unreadable }
}

/** The items with the failed ones first, each group in its own order. */
export function failedFirst<T>(
  items: readonly T[],
  stateOf: (item: T) => string | undefined
): T[] {
  const failed = (item: T) => Number(stateOf(item) === 'failed')
  return [...items].sort((a, b) => failed(b) - failed(a))
}

function matchesTarget(entry: ManifestTest, target: TraceTarget): boolean {
  return (
    entry.test.uid === target.uid &&
    (target.specFile === undefined ||
      entry.test.specFile === target.specFile) &&
    (target.sessionId === undefined ||
      entry.manifest.sessionId === target.sessionId)
  )
}

function ambiguity(target: TraceTarget, count: number, dir: string): string {
  return target.specFile === undefined
    ? `uid ${target.uid} names ${count} tests in ${dir}; give the spec file, or the session for the same test on several browsers`
    : `uid ${target.uid} in ${target.specFile} names ${count} tests in ${dir}, one per session; give the session`
}

function pickTest(
  dir: string,
  tests: ManifestTest[],
  target: TraceTarget | undefined,
  note: string
): ManifestTest {
  if (!target) {
    if (tests.length === 1) {
      return tests[0]!
    }
    const failed = failedFirst(tests, ({ test }) => test.state)
    throw new Error(
      `${dir} records ${tests.length} tests; name one by its uid:\n${listed(failed.map(describeTest))}${note}`
    )
  }
  const matches = tests.filter((entry) => matchesTarget(entry, target))
  if (matches.length === 0) {
    throw new Error(
      `No test with uid ${target.uid}${target.specFile ? ` in ${target.specFile}` : ''} in the artifacts manifests in ${dir}${note}`
    )
  }
  if (matches.length > 1) {
    throw new Error(
      `${ambiguity(target, matches.length, dir)}:\n${listed(matches.map(describeTest))}${note}`
    )
  }
  return matches[0]!
}

function attemptOf(
  test: ParsedManifestTest,
  target: TraceTarget | undefined
): number {
  const final = finalAttemptOf(test)
  const attempt = target?.attempt ?? final
  if (!Number.isInteger(attempt) || attempt < 0 || attempt > final) {
    throw new Error(
      `"${test.title}" has no attempt ${attempt}; its attempts are 0 to ${final}`
    )
  }
  return attempt
}

// A retry only follows a failure, so an earlier attempt without a record is not reported as anything.
function stateOf(
  test: ParsedManifestTest,
  attempt: number
): string | undefined {
  if (attempt === finalAttemptOf(test)) {
    return test.state
  }
  return test.attempts?.find((record) => record.attempt === attempt)?.state
}

async function zipOf(
  entry: ManifestTest,
  attempt: number,
  allowedRoots: readonly string[]
): Promise<FolderTrace> {
  const { dir, manifest, test } = entry
  const artifact = traceArtifactFor(manifest, test, attempt)
  if (!artifact?.retained) {
    throw new Error(
      `The run kept no trace zip for "${test.title}" attempt ${attempt}; a retain policy such as retain-on-failure drops the traces of passing tests`
    )
  }
  const zipPath = await guardedRealPath(
    path.resolve(dir, artifact.path),
    allowedRoots
  )
  const manifestUids = new Set(manifest.tests.map(({ uid }) => uid))
  return {
    zipPath,
    test: {
      uid: test.uid,
      title: test.title,
      specFile: test.specFile,
      attempt,
      state: stateOf(test, attempt),
      sharedZip: sharesTraceArtifact(artifact, test, manifestUids)
    }
  }
}

/** The zips under a folder, searched to MAX_FOLDER_DEPTH and sorted by path; a symlinked zip is left out, and named in `symlinks` when the caller passes a list. */
export async function zipsUnder(
  root: string,
  symlinks?: string[]
): Promise<string[]> {
  const zips: string[] = []
  let visited = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (++visited > MAX_FOLDER_ENTRIES) {
        throw new Error(
          `${root} holds more than ${MAX_FOLDER_ENTRIES} entries; open a zip or a smaller folder`
        )
      }
      const full = path.join(dir, entry.name)
      if (entry.isDirectory() && depth > 0) {
        await walk(full, depth - 1)
      } else if (entry.name.endsWith('.zip')) {
        if (entry.isFile()) {
          zips.push(full)
        } else if (entry.isSymbolicLink()) {
          symlinks?.push(full)
        }
      }
    }
  }
  await walk(root, MAX_FOLDER_DEPTH)
  return zips.sort()
}

async function zipWithoutManifest(
  dir: string,
  target: TraceTarget | undefined,
  note: string
): Promise<FolderTrace> {
  const zips = await zipsUnder(dir)
  if (zips.length === 1 && !target) {
    return { zipPath: zips[0]! }
  }
  if (zips.length === 0) {
    throw new Error(
      `${dir} holds no artifacts manifest and no trace zip${note}`
    )
  }
  const reason = target
    ? 'has no artifacts manifest, so a test cannot be found by its uid'
    : `holds ${zips.length} trace zips and no artifacts manifest`
  throw new Error(
    `${dir} ${reason}; open one of its zips:\n${listed(zips.map((zip) => path.relative(dir, zip)))}${note}`
  )
}

/** The zip a folder holds for the target test: through its artifacts manifests when it has any, else its only zip. */
export async function traceInFolder(
  dir: string,
  target: TraceTarget | undefined,
  allowedRoots: readonly string[]
): Promise<FolderTrace> {
  const { tests, unreadable } = await manifestTestsIn(dir)
  const note = skippedNote(unreadable)
  if (!tests) {
    return zipWithoutManifest(dir, target, note)
  }
  const entry = pickTest(dir, tests, target, note)
  try {
    return await zipOf(entry, attemptOf(entry.test, target), allowedRoots)
  } catch (error) {
    // A skipped manifest may be the one that held the test's zip or attempt.
    if (!note) {
      throw error
    }
    throw new Error(`${(error as Error).message}${note}`, { cause: error })
  }
}
