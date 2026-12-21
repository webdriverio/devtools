import fs from 'node:fs/promises'
import path from 'node:path'
import { retriedRows, traceOutcome, TRACE_OUTCOME } from '@wdio/devtools-shared'
import type { ParsedManifestArtifact } from '@wdio/devtools-trace/artifacts-manifest-reader'
import {
  finalAttemptOf,
  traceArtifactFor
} from '@wdio/devtools-trace/final-attempt-artifacts'
import {
  clipText,
  fitted,
  itemBudget,
  pageOf,
  queryBudgetOf
} from './budget.js'
import {
  MAX_LIST_TEXT_CHARS,
  MAX_LISTED_ZIPS,
  MAX_TITLE_CHARS,
  PAGE_SCOPE
} from './constants.js'
import { guardedRealPath, isWithin } from './local-paths.js'
import { openTrace, traceStateOf, type TraceState } from './open-trace.js'
import {
  failedFirst,
  manifestTestsIn,
  zipsUnder,
  type ManifestTest
} from './output-folder.js'
import {
  checkedRedactPatterns,
  patternRedactor,
  type PatternRedactor
} from './redact-patterns.js'
import { testTree } from './steps.js'
import type {
  ListedTest,
  OpenTraceOptions,
  Page,
  PageRequest,
  TestNode
} from './types.js'

// A zip outside the folder would only be refused by openTrace, so it is not offered.
function zipIn(dir: string, artifact: ParsedManifestArtifact | undefined) {
  const zipPath = artifact?.retained && path.resolve(dir, artifact.path)
  return zipPath && isWithin(dir, zipPath)
    ? { zip: path.relative(dir, zipPath) }
    : {}
}

// Only the title is masked: the uid, spec file and zip are what a caller passes back to open the test.
function fromManifest(
  { dir, manifest, test }: ManifestTest,
  redactor: PatternRedactor | undefined
): ListedTest {
  return {
    uid: test.uid,
    title:
      redactor && test.title !== undefined
        ? redactor.text(test.title)
        : test.title,
    specFile: test.specFile,
    sessionId: manifest.sessionId,
    outcome: test.state ?? TRACE_OUTCOME.UNKNOWN,
    attempts: finalAttemptOf(test) + 1,
    ...zipIn(dir, traceArtifactFor(manifest, test))
  }
}

const UNREADABLE = 'unreadable'

// The reader's messages can quote what the zip holds (an entry's name, the text a JSON parser failed on), so a reason is one of these.
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (error instanceof SyntaxError) {
    return 'a stream in it is not valid JSON'
  }
  if (
    message === 'Not a zip archive' ||
    message === 'The zip archive is truncated'
  ) {
    return message
  }
  return /limit$/.test(message)
    ? 'Larger than the size limit'
    : 'An entry in it cannot be read'
}

// A zip's tree carries no node kinds, so its tests are the steps that hold no other step: a pytest test, a mocha `it`.
function leaves(nodes: readonly TestNode[]): TestNode[] {
  return nodes.flatMap((node) =>
    node.children ? leaves(node.children) : [node]
  )
}

async function testsInZip(
  dir: string,
  zipPath: string,
  options: OpenTraceOptions
): Promise<ListedTest[]> {
  const zip = path.relative(dir, zipPath)
  let state: TraceState
  try {
    state = traceStateOf((await openTrace(zipPath, options)).handle)
  } catch (error) {
    return [{ zip, outcome: UNREADABLE, reason: reasonOf(error) }]
  }
  const tests = leaves(testTree(state, retriedRows(state.data.trace.commands)))
  if (tests.length === 0) {
    return [{ outcome: traceOutcome(state.data), zip }]
  }
  return tests.map(({ title, callId, outcome }) => ({
    title,
    callId,
    outcome,
    zip
  }))
}

// One zip at a time, so a folder of large traces holds one payload in memory.
async function testsInZips(
  dir: string,
  options: OpenTraceOptions
): Promise<ListedTest[]> {
  const zips = await zipsUnder(dir)
  if (zips.length > MAX_LISTED_ZIPS) {
    throw new Error(
      `${dir} holds ${zips.length} trace zips, more than the ${MAX_LISTED_ZIPS} a listing opens; list a subfolder`
    )
  }
  const listed: ListedTest[] = []
  for (const zipPath of zips) {
    listed.push(...(await testsInZip(dir, zipPath, options)))
  }
  return listed
}

// Only the title is cut: the uid, zip and callId are what a caller passes back to open the test.
function cutTo(test: ListedTest, cut: number): ListedTest {
  return test.title === undefined
    ? test
    : { ...test, title: clipText(test.title, Math.min(MAX_TITLE_CHARS, cut)) }
}

/** The tests in a run's output folder, failed first: from its artifacts manifests, or, without one, from each zip's own rows. */
export async function listTraces(
  folder: string,
  options: OpenTraceOptions = {},
  request: PageRequest = {}
): Promise<Page<ListedTest>> {
  const maxChars = queryBudgetOf(request.maxChars)
  const dir = await guardedRealPath(folder, options.allowedRoots ?? [])
  if (!(await fs.stat(dir)).isDirectory()) {
    throw new Error(`${folder} is not a folder: open a zip with openTrace`)
  }
  const patterns = checkedRedactPatterns(options.redactPatterns)
  const redactor =
    options.redact === false ? undefined : patterns && patternRedactor(patterns)
  const { tests, unreadable } = await manifestTestsIn(dir)
  const listed = failedFirst(
    [
      ...(tests
        ? tests.map((test) => fromManifest(test, redactor))
        : await testsInZips(dir, options)),
      ...unreadable.map(({ file, reason }) => ({
        manifest: path.basename(file),
        outcome: UNREADABLE,
        reason
      }))
    ],
    (test) => test.outcome
  )
  const scope = JSON.stringify([PAGE_SCOPE.LIST, dir])
  const budget = itemBudget(listed.length, request.maxChars, scope)
  const items = listed.map((test) =>
    fitted((cut) => cutTo(test, cut), MAX_LIST_TEXT_CHARS, budget)
  )
  const page = pageOf(items, request, { scope })
  // Only a page's first item can overrun, and its identifiers stay whole, so it is refused rather than cut.
  const over = JSON.stringify(page.items[0] ?? null).length - budget
  if (over > 0) {
    throw new Error(
      `A test's uid, specFile, sessionId or zip does not fit maxChars ${maxChars}; ask with a maxChars of at least ${maxChars + over}`
    )
  }
  return page
}
