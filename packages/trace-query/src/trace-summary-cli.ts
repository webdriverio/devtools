import fs from 'node:fs/promises'
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  DEFAULT_SUMMARY_CHARS,
  DEFAULT_SUMMARY_TOTAL_CHARS,
  MIN_QUERY_CHARS
} from './constants.js'
import { openTrace, redactedTest, traceStateOf } from './open-trace.js'
import {
  recordedFailuresOf,
  unrecordedFailureOf
} from './trace-summary-facts.js'
import { tracesToSummarize, zipOf } from './trace-summary-inputs.js'
import { summaryMarkdown } from './trace-summary-markdown.js'
import type {
  SummaryInput,
  SummaryIo,
  SummaryReport,
  TraceLabel
} from './trace-summary-types.js'
import type { OpenedTrace, TraceSelection } from './types.js'

const SUMMARY_USAGE = `Usage: wdio-trace-summary <trace.zip | output folder>... [--json] [--max-chars N] [--max-total-chars N]

Prints the facts of each failed test a devtools trace records: the failed command with its expected and received values, the test source around it, the failed requests and the page's console errors. In a folder with artifacts manifests, it summarizes each failed test they list; in a folder without, every zip under it.
It reads local files only and makes no network request. Typed passwords and credential headers read as ••••.

  --json               Print JSON instead of Markdown.
  --max-chars N        Characters each failed test's section may take (default ${DEFAULT_SUMMARY_CHARS}, at least ${MIN_QUERY_CHARS}).
  --max-total-chars N  UTF-8 bytes the whole output may take (default ${DEFAULT_SUMMARY_TOTAL_CHARS}, at least ${MIN_QUERY_CHARS}); failed tests past it are counted, not shown.
  -h, --help           Print this help.

It exits 0 even when tests failed or a trace cannot be read, and 2 for a bad option or no path.
`

interface SummaryOptions {
  paths: string[]
  json: boolean
  maxChars: number
  maxTotalChars: number
  help: boolean
}

/** What a read zip leaves for a later path that lists it: its label and the titles its sections already cover. */
interface ReadZip {
  label: TraceLabel
  titles: Set<string>
}

/** An input and the manifest's test it opens its zip for. */
interface ZipInput {
  input: SummaryInput
  test?: TraceSelection
}

/** What one run carries across the paths it was given. */
interface SummaryRun {
  cwd: string
  maxChars: number
  report: SummaryReport
  seenPaths: Set<string>
  zips: Map<string, ReadZip>
}

function charsOption(
  name: string,
  given: string | undefined,
  fallback: number
) {
  const value = given === undefined ? fallback : Number(given)
  if (!Number.isInteger(value) || value < MIN_QUERY_CHARS) {
    throw new Error(
      `--${name} must be a whole number of at least ${MIN_QUERY_CHARS}, got ${given}`
    )
  }
  return value
}

function optionsOf(argv: readonly string[]): SummaryOptions {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      json: { type: 'boolean' },
      'max-chars': { type: 'string' },
      'max-total-chars': { type: 'string' }
    }
  })
  return {
    paths: positionals,
    json: values.json ?? false,
    maxChars: charsOption(
      'max-chars',
      values['max-chars'],
      DEFAULT_SUMMARY_CHARS
    ),
    maxTotalChars: charsOption(
      'max-total-chars',
      values['max-total-chars'],
      DEFAULT_SUMMARY_TOTAL_CHARS
    ),
    help: values.help ?? false
  }
}

// Single quotes keep a POSIX shell from expanding anything. Windows has no quoting both cmd.exe and PowerShell honour (PowerShell also reads typographic quotes as quotes), so only letters, digits and plain punctuation get a command there.
function shellWord(text: string, windows: boolean): string | undefined {
  if (/^[\w@+=:,./-]+$/.test(text)) {
    return text
  }
  if (windows) {
    return /^[\p{L}\p{N}_@+=:,./ -]+$/u.test(text) ? `"${text}"` : undefined
  }
  return `'${text.replaceAll("'", "'\\''")}'`
}

/** A zip's path as the summary shows it, with forward slashes, and the command that opens it in the player, quoted for the platform's shell. */
export function traceLabelText(
  file: string,
  sep: string = path.sep
): { trace: string; open: string } {
  const windows = sep === '\\'
  const trace = windows ? file.replaceAll('\\', '/') : file
  return {
    trace,
    open: `npx --package @wdio/devtools-backend show-trace ${shellWord(trace, windows) ?? '<the trace path above>'}`
  }
}

function shown(file: string, cwd: string): string {
  const relative = path.relative(cwd, file)
  const inside =
    relative && !relative.startsWith('..') && !path.isAbsolute(relative)
  return traceLabelText(inside ? relative : file).trace
}

function labelOf(opened: OpenedTrace, cwd: string): TraceLabel {
  return {
    ...traceLabelText(shown(opened.source, cwd)),
    ...(opened.test ? { test: opened.test } : {})
  }
}

// The trace shows a runner's full test title without its suite's prefix.
function coveredIn(titles: Set<string>, title: string): boolean {
  return [...titles].some(
    (shown) => shown === title || title.endsWith(` ${shown}`)
  )
}

async function readZip(run: SummaryRun, opened: OpenedTrace): Promise<ReadZip> {
  const label = labelOf(opened, run.cwd)
  const failed = await recordedFailuresOf(opened.handle, label, run.maxChars)
  run.report.failedTests.push(...failed)
  if (failed.length === 0 && label.test?.state !== 'failed') {
    run.report.passedTraces.push(label.trace)
  }
  return { label, titles: new Set(failed.map(({ title }) => title)) }
}

// Every test of a zip is summarized from one read, and the handle is dropped before the next zip opens, so one trace at a time is in memory.
async function summarizeZip(
  run: SummaryRun,
  zipPath: string,
  inputs: ZipInput[],
  root: string
): Promise<void> {
  const known = run.zips.get(zipPath)
  if (known && inputs.every(({ test }) => !test)) {
    return
  }
  const { input } = inputs[0]!
  const opened = await openTrace(
    input.location,
    { allowedRoots: [root] },
    input.target
  )
  const zip = known ?? (await readZip(run, opened))
  run.zips.set(zipPath, zip)
  const { redactor } = traceStateOf(opened.handle)
  for (const { test } of inputs) {
    const shown = test && redactedTest(test, redactor)
    if (shown?.state === 'failed' && !coveredIn(zip.titles, shown.title)) {
      zip.titles.add(shown.title)
      run.report.failedTests.push(
        unrecordedFailureOf(opened.handle, shown, zip.label, run.maxChars)
      )
    }
  }
}

function unreadableInput(run: SummaryRun, input: SummaryInput) {
  return (error: unknown) => {
    run.report.unreadable.push({
      trace: shown(input.location, run.cwd),
      error: (error as Error).message
    })
  }
}

async function inputsByZip(
  run: SummaryRun,
  traces: SummaryInput[],
  root: string
): Promise<Map<string, ZipInput[]>> {
  const byZip = new Map<string, ZipInput[]>()
  for (const input of traces) {
    await zipOf(input, root).then(
      ({ zipPath, test }) => {
        const group = byZip.get(zipPath) ?? []
        group.push({ input, test })
        byZip.set(zipPath, group)
      },
      unreadableInput(run, input)
    )
  }
  return byZip
}

async function summarizePath(run: SummaryRun, given: string): Promise<void> {
  const found = await tracesToSummarize(given, run.cwd)
  if (run.seenPaths.has(found.location)) {
    return
  }
  run.seenPaths.add(found.location)
  const { report } = run
  report.notFailedTests = (report.notFailedTests ?? 0) + found.notFailedTests
  for (const { location, error } of found.skipped) {
    report.unreadable.push({ trace: shown(location, run.cwd), error })
  }
  const byZip = await inputsByZip(run, found.traces, found.root)
  for (const [zipPath, inputs] of byZip) {
    await summarizeZip(run, zipPath, inputs, found.root).catch(
      unreadableInput(run, inputs[0]!.input)
    )
  }
}

/** Every failed test the paths hold; a path or trace that cannot be read is reported in `unreadable` and the rest are still read. */
async function summaryReport(
  paths: readonly string[],
  cwd: string,
  maxChars: number
): Promise<SummaryReport> {
  const run: SummaryRun = {
    cwd: await fs.realpath(cwd),
    maxChars,
    report: { failedTests: [], passedTraces: [], unreadable: [] },
    seenPaths: new Set(),
    zips: new Map()
  }
  for (const given of paths) {
    await summarizePath(run, given).catch((error: unknown) =>
      run.report.unreadable.push({
        trace: given,
        error: (error as Error).message
      })
    )
  }
  if (!run.report.notFailedTests) {
    delete run.report.notFailedTests
  }
  return run.report
}

/** The report as JSON with as many failed tests, in order, as fit `maxTotalChars` UTF-8 bytes, counting the rest in `omittedFailedTests`. */
function fittedFailedTests(report: SummaryReport, maxTotalChars: number) {
  const all = report.failedTests
  const text = (shown: number) =>
    `${JSON.stringify(
      {
        ...report,
        failedTests: all.slice(0, shown),
        ...(shown < all.length
          ? { omittedFailedTests: all.length - shown }
          : {})
      },
      null,
      2
    )}\n`
  let [low, high] = [0, all.length]
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(text(middle)) <= maxTotalChars) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return text(low)
}

/** `fittedFailedTests`, with `passedTraces` and `unreadable` replaced by their counts when they alone exceed `maxTotalChars`. */
function fittedJson(report: SummaryReport, maxTotalChars: number): string {
  const text = fittedFailedTests(report, maxTotalChars)
  if (Buffer.byteLength(text) <= maxTotalChars) {
    return text
  }
  return fittedFailedTests(
    {
      ...report,
      passedTraces: [],
      omittedPassedTraces: report.passedTraces.length,
      unreadable: [],
      omittedUnreadable: report.unreadable.length
    },
    maxTotalChars
  )
}

/** The `wdio-trace-summary` command: writes the summary as Markdown or JSON and returns its exit code, 0 even when tests failed or a trace could not be read, 2 for a usage error. */
export async function runTraceSummary(
  argv: readonly string[],
  io: SummaryIo
): Promise<number> {
  let options: SummaryOptions
  try {
    options = optionsOf(argv)
  } catch (error) {
    io.writeError(`${(error as Error).message}\n\n${SUMMARY_USAGE}`)
    return 2
  }
  if (options.help) {
    io.write(SUMMARY_USAGE)
    return 0
  }
  if (options.paths.length === 0) {
    io.writeError(`Give a trace zip or an output folder.\n\n${SUMMARY_USAGE}`)
    return 2
  }
  const report = await summaryReport(options.paths, io.cwd, options.maxChars)
  io.write(
    options.json
      ? fittedJson(report, options.maxTotalChars)
      : summaryMarkdown(report, options.maxChars, options.maxTotalChars)
  )
  return 0
}
