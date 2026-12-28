import { clueHeading } from '@wdio/devtools-shared'

import { clipText } from './budget.js'
import { MAX_LIST_TEXT_CHARS, MAX_TITLE_CHARS } from './constants.js'
import type {
  FailedTestSummary,
  SummaryFailure,
  SummaryReport,
  SummaryRequest
} from './trace-summary-types.js'
import type { FailureCause } from './types.js'

const MORE_LINE_RESERVE = 30
const CUT_NOTE = '_Cut to fit the section; open the trace for the rest._\n\n'

function longestBacktickRun(text: string): number {
  return Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
}

// Every recorded text goes in a code span or block, where GitHub neither formats, links, mentions nor decodes entities.
function code(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim() || ' '
  const ticks = '`'.repeat(longestBacktickRun(line) + 1)
  const pad = line.startsWith('`') || line.endsWith('`') ? ' ' : ''
  return `${ticks}${pad}${line}${pad}${ticks}`
}

function fenced(lines: readonly string[]): string {
  const body = lines.join('\n')
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(body) + 1))
  return `${fence}text\n${body}\n${fence}`
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

function requestLine({ method, url, status, statusText }: SummaryRequest) {
  const outcome = [
    ...(status === undefined ? [] : [String(status)]),
    ...(statusText ? [code(statusText)] : [])
  ]
  return [`- ${code(method ? `${method} ${url}` : url)}`, ...outcome].join(' ')
}

function listBlock(
  heading: string,
  lines: string[],
  omitted: number | undefined
): string[] {
  if (lines.length === 0) {
    return []
  }
  const more = omitted ? [`- and ${omitted} more`] : []
  return [`**${heading}**\n\n${[...lines, ...more].join('\n')}`]
}

function causeLines(cause: FailureCause): string[] {
  return [
    `- ${code(cause.text)}`,
    ...(cause.detail ? [`  - ${code(cause.detail)}`] : []),
    // The library's own words, never recorded text.
    ...(cause.advice ? [`  - ${cause.advice}`] : []),
    ...(cause.onPage?.length
      ? [
          `  - On the page instead: ${cause.onPage.map(({ label, selector }) => `${code(label)} as ${code(selector)}`).join(', ')}`
        ]
      : [])
  ]
}

function causesBlock({ causes = [] }: SummaryFailure): string[] {
  const byHeading = new Map<string, string[]>()
  for (const cause of causes) {
    const heading = clueHeading(cause.kind, cause.likely === true)
    byHeading.set(heading, [
      ...(byHeading.get(heading) ?? []),
      ...causeLines(cause)
    ])
  }
  return [...byHeading].flatMap(([heading, lines]) =>
    listBlock(heading, lines, undefined)
  )
}

function failureBlocks({ failure }: FailedTestSummary): string[] {
  if (!failure) {
    return [
      '**No failed command or step was recorded.** The run marks the test failed, so it failed outside them, such as in a hook; open the trace for its log.'
    ]
  }
  const noun = failure.kind === 'step' ? 'step' : 'command'
  const at = failure.callSite ? ` at ${code(failure.callSite)}` : ''
  const values = [
    ...(failure.expected ? [`- Expected: ${code(failure.expected)}`] : []),
    ...(failure.actual ? [`- Received: ${code(failure.actual)}`] : [])
  ]
  return [
    `**Failed ${noun}:** ${code(failure.title)}${at}`,
    ...causesBlock(failure),
    fenced(failure.message.split('\n')),
    ...(values.length ? [values.join('\n')] : []),
    ...(failure.source ? [fenced(failure.source)] : [])
  ]
}

function blocksOf(test: FailedTestSummary): string[] {
  const where = test.aroundFailure ? ' around the failed command' : ''
  const links = [
    ...(test.specFile
      ? [`- Spec: ${code(clipText(test.specFile, MAX_LIST_TEXT_CHARS))}`]
      : []),
    `- Trace: ${code(clipText(test.trace, MAX_LIST_TEXT_CHARS))}`,
    `- Open it: ${code(clipText(test.open, MAX_LIST_TEXT_CHARS))}`
  ]
  return [
    `## ${code(clipText(test.title, MAX_TITLE_CHARS))}`,
    links.join('\n'),
    ...failureBlocks(test),
    ...listBlock(
      `Failed requests${where}`,
      test.failedRequests.map(requestLine),
      test.omittedRequests
    ),
    ...listBlock(
      `Console errors${where}`,
      test.consoleErrors.length
        ? [fenced(test.consoleErrors.map((line) => line || '(empty line)'))]
        : [],
      test.omittedConsoleErrors
    )
  ]
}

/** One failed test's section within `maxChars`: blocks that do not fit are left out, saying so, and the section is cut only when its heading and links alone exceed it. */
function sectionOf(test: FailedTestSummary, maxChars: number): string {
  let section = ''
  let cut = false
  for (const block of blocksOf(test)) {
    const next = `${section}${block}\n\n`
    if (next.length + CUT_NOTE.length <= maxChars) {
      section = next
    } else {
      cut = true
    }
  }
  const whole = cut ? `${section}${CUT_NOTE}` : section
  return whole.length > maxChars ? clipText(whole, maxChars) : whole
}

function countsLine(report: SummaryReport): string {
  const failed = report.failedTests.length
  const traces =
    new Set(report.failedTests.map((test) => test.trace)).size +
    report.passedTraces.length
  const notFailed = report.notFailedTests
  return [
    `${failed ? count(failed, 'failed test') : 'No failed test'} in ${count(traces, 'trace')}.`,
    ...(notFailed ? [`${count(notFailed, 'test')} did not fail.`] : []),
    ...(report.unreadable.length
      ? [`${count(report.unreadable.length, 'trace')} could not be read.`]
      : [])
  ].join(' ')
}

function moreLine(omitted: number): string {
  return omitted
    ? `_…and ${count(omitted, 'more failed test')} not shown; raise --max-total-chars to see them._\n\n`
    : ''
}

/** The sections that fit `room` UTF-8 bytes, in order, and how many were left out. */
function fittedSections(
  sections: readonly string[],
  room: number
): { shown: string; omitted: number } {
  let shown = ''
  let used = 0
  let at = 0
  for (; at < sections.length; at++) {
    const size = Buffer.byteLength(sections[at]!)
    const reserve =
      at + 1 < sections.length
        ? Buffer.byteLength(moreLine(sections.length))
        : 0
    if (used + size + reserve > room) {
      break
    }
    shown += sections[at]
    used += size
  }
  return { shown, omitted: sections.length - at }
}

// Whole lines only, so a cut never leaves a code span open.
function notReadBlock(report: SummaryReport, room: number): string {
  if (report.unreadable.length === 0) {
    return ''
  }
  let block = '## Not read\n\n'
  let used = block.length
  let at = 0
  for (const { trace, error } of report.unreadable) {
    const line = `- ${code(trace)}: ${code(clipText(error, MAX_LIST_TEXT_CHARS))}\n`
    const size = Buffer.byteLength(line)
    if (used + size + MORE_LINE_RESERVE > room) {
      break
    }
    block += line
    used += size
    at++
  }
  const omitted = report.unreadable.length - at
  return `${block}${omitted ? `- and ${omitted} more\n` : ''}`
}

/** The report as Markdown for a CI log, a job summary or a pull request comment: each failed test's section within `maxChars` characters, and the whole within `maxTotalBytes` UTF-8 bytes, counting the failed tests left out. */
export function summaryMarkdown(
  report: SummaryReport,
  maxChars: number,
  maxTotalBytes: number
): string {
  const head = `# Trace summary\n\n${countsLine(report)}\n\n`
  const notRead = notReadBlock(report, maxTotalBytes / 4)
  const { shown, omitted } = fittedSections(
    report.failedTests.map((test) => sectionOf(test, maxChars)),
    maxTotalBytes - Buffer.byteLength(head) - Buffer.byteLength(notRead)
  )
  return `${head}${shown}${moreLine(omitted)}${notRead}`
}
