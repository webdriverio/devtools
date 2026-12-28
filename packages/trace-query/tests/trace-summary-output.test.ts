// What the summary's Markdown and its player command make of recorded text, apart from reading any trace.

import { describe, expect, it } from 'vitest'
import { FAILURE_CLUE } from '@wdio/devtools-shared'
import { traceLabelText } from '../src/trace-summary-cli.js'
import { summaryMarkdown } from '../src/trace-summary-markdown.js'
import type { FailureCause } from '../src/types.js'
import type {
  FailedTestSummary,
  SummaryReport
} from '../src/trace-summary-types.js'

const HOSTILE =
  '@octocat fixes https://evil.example #12 &lt;b&gt; </details><img src=x> `tick` ``` fence'
const LIVE = ['@octocat', 'https://', '#12', '&lt;', '<img', '</details>']
const LONG_LINE = 'x'.repeat(5_000)

function failedTest(text: string): FailedTestSummary {
  return {
    title: text,
    specFile: text,
    trace: 'run/trace.zip',
    open: 'npx --package @wdio/devtools-backend show-trace run/trace.zip',
    failure: {
      kind: 'step',
      title: text,
      message: `${text}\n${LONG_LINE}`,
      expected: text,
      actual: text,
      callSite: `${text}:3`,
      source: [`>3 | ${text}`]
    },
    failedRequests: [{ method: 'GET', url: text, status: 0, statusText: text }],
    consoleErrors: [text, LONG_LINE]
  }
}

/** The Markdown with every fenced block and code span taken out: what GitHub would format, link or mention. */
function outsideCode(markdown: string): string {
  const kept: string[] = []
  let fence: string | undefined
  for (const line of markdown.split('\n')) {
    if (fence !== undefined) {
      fence = line === fence ? undefined : fence
      continue
    }
    const opening = /^(`{3,})text$/.exec(line)
    if (opening) {
      fence = opening[1]
      continue
    }
    kept.push(line.replace(/(`+)(?:(?!\1)[\s\S])*?\1/g, ''))
  }
  return kept.join('\n')
}

describe('summary Markdown of recorded text', () => {
  const report: SummaryReport = {
    failedTests: [failedTest(HOSTILE), failedTest(LONG_LINE)],
    passedTraces: [],
    unreadable: [{ trace: HOSTILE, error: HOSTILE }]
  }
  const markdown = summaryMarkdown(report, 4_000, 900_000)

  it('leaves no mention, link, issue reference, entity or tag outside code', () => {
    const outside = outsideCode(markdown)
    for (const live of LIVE) {
      expect(outside).not.toContain(live)
    }
    expect(outside).not.toContain('x'.repeat(100))
    expect(markdown).toContain('@octocat')
  })

  it('keeps each heading on one line, inside a code span', () => {
    const headings = markdown
      .split('\n')
      .filter((line) => line.startsWith('## '))
    expect(headings).toHaveLength(3)
    for (const heading of headings.slice(0, 2)) {
      expect(heading).toMatch(/^## (`+) .*[^`] \1$|^## (`+)[^ `].*[^ `]\2$/)
    }
  })

  it('keeps what was only recorded nearby apart from the likely cause', () => {
    const [failed] = report.failedTests
    const causes = [
      { kind: FAILURE_CLUE.FAILED_REQUEST, likely: true, text: 'answered 500' },
      { kind: FAILURE_CLUE.PAGE_ERROR, text: 'an older warning' }
    ] as FailureCause[]
    const listed = summaryMarkdown(
      {
        ...report,
        failedTests: [{ ...failed, failure: { ...failed.failure!, causes } }]
      },
      4_000,
      900_000
    )
    expect(listed).toMatch(
      /\*\*Likely cause\*\*\n\n- `answered 500`\n\n\*\*Recorded nearby\*\*\n\n- `an older warning`/
    )
  })

  it('trims a code span rather than padding it unevenly', () => {
    const spaced = summaryMarkdown(
      {
        failedTests: [failedTest(' a ')],
        passedTraces: [],
        unreadable: []
      },
      4_000,
      900_000
    )
    expect(spaced).toContain('**Failed step:** `a`')
  })
})

describe('summary Markdown of a long trace path', () => {
  it('clips the trace and its command so the section keeps them within --max-chars', () => {
    const trace = `${'deep/'.repeat(1_000)}trace.zip`
    const markdown = summaryMarkdown(
      {
        failedTests: [
          {
            ...failedTest('a title'),
            trace,
            open: `npx --package @wdio/devtools-backend show-trace ${trace}`
          }
        ],
        passedTraces: [],
        unreadable: []
      },
      4_000,
      900_000
    )
    const section = markdown.slice(markdown.indexOf('## '))
    expect(section.length).toBeLessThanOrEqual(4_000)
    expect(section).toMatch(/- Trace: `deep\/.*… \(cut, 5009 chars\)`/)
    expect(section).toMatch(/- Open it: `npx --package .*… \(cut, \d+ chars\)`/)
  })
})

describe('the command that opens a trace', () => {
  it('leaves a plain path bare', () => {
    expect(traceLabelText('run/trace.zip', '/')).toEqual({
      trace: 'run/trace.zip',
      open: 'npx --package @wdio/devtools-backend show-trace run/trace.zip'
    })
  })

  it('writes a Windows path with forward slashes, in double quotes when it has a space', () => {
    expect(traceLabelText('test results\\login\\trace.zip', '\\')).toEqual({
      trace: 'test results/login/trace.zip',
      open: 'npx --package @wdio/devtools-backend show-trace "test results/login/trace.zip"'
    })
  })

  it('single-quotes a POSIX path, so a shell expands nothing in it', () => {
    expect(traceLabelText('it\'s "$HOME"/`x`!\\.zip', '/').open).toBe(
      "npx --package @wdio/devtools-backend show-trace 'it'\\''s \"$HOME\"/`x`!\\.zip'"
    )
  })

  it('gives no command for a Windows path a shell would expand, only the path to open', () => {
    for (const name of [
      '%USERPROFILE%',
      '$env:x',
      '`x',
      'a!b',
      'a^b',
      'a&b',
      'a\u201Cb',
      'a\u201Db'
    ]) {
      expect(traceLabelText(`run\\${name}.zip`, '\\').open).toBe(
        'npx --package @wdio/devtools-backend show-trace <the trace path above>'
      )
    }
    expect(traceLabelText('テスト results\\trace.zip', '\\').open).toBe(
      'npx --package @wdio/devtools-backend show-trace "テスト results/trace.zip"'
    )
  })
})
