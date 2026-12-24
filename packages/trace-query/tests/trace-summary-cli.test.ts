// The wdio-trace-summary command run in-process on the fixtures of every adapter, on output folders, and on written traces for masking and size.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ARTIFACTS_MANIFEST_VERSION,
  REDACTED_SECRET,
  type CommandLog
} from '@wdio/devtools-shared'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as OpenTraceModule from '../src/open-trace.js'
import { runTraceSummary } from '../src/trace-summary-cli.js'
import type { SummaryReport } from '../src/trace-summary-types.js'
import {
  fixtureBytes,
  fixtures,
  writtenZip,
  type WrittenRun
} from './traces.js'

const FIXTURE_DIR = fileURLToPath(
  new URL('../../trace/tests/fixtures/trace-formats/', import.meta.url)
)
const FAILED_WDIO = 'wdio-mocha-2026-11-10-ee505b9c.zip'
const PASSED_WDIO = 'wdio-mocha-2026-10-28-14977b93.zip'
const SESSION_SELENIUM = 'selenium-mocha-2026-11-10-ee505b9c.zip'
const FAILED_NIGHTWATCH = 'nightwatch-bdd-2026-11-10-ee505b9c.zip'
const PASSED_PYTHON = 'python-pytest-2026-11-10-ee505b9c.zip'
const SHOW_TRACE = 'npx --package @wdio/devtools-backend show-trace'
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const opened = vi.hoisted(() => [] as string[])
// How many handles an earlier openTrace returned are still reachable, after a full collection, as each zip is opened.
const heldAtOpen = vi.hoisted(() => [] as number[])
vi.mock('../src/open-trace.js', async (importOriginal) => {
  const real = await importOriginal<typeof OpenTraceModule>()
  const v8 = await import('node:v8')
  const vm = await import('node:vm')
  v8.setFlagsFromString('--expose-gc')
  const collect = vm.runInNewContext('gc') as () => void
  const handles: WeakRef<object>[] = []
  return {
    ...real,
    openTrace: async (...args: Parameters<typeof real.openTrace>) => {
      opened.push(args[0])
      // A WeakRef keeps its target alive until the job that made it ends.
      await new Promise((resolve) => setImmediate(resolve))
      collect()
      heldAtOpen.push(handles.filter((handle) => handle.deref()).length)
      const result = await real.openTrace(...args)
      handles.push(new WeakRef(result.handle))
      return result
    }
  }
})
beforeEach(() => {
  opened.length = 0
  heldAtOpen.length = 0
})

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tq-cli-')))
afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

function put(file: string, bytes: Uint8Array | string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
  return file
}

async function run(
  argv: string[],
  cwd = FIXTURE_DIR
): Promise<{ code: number; out: string; err: string }> {
  let out = ''
  let err = ''
  const code = await runTraceSummary(argv, {
    cwd,
    write: (text) => {
      out += text
    },
    writeError: (text) => {
      err += text
    }
  })
  return { code, out, err }
}

async function json(argv: string[], cwd?: string): Promise<SummaryReport> {
  const { code, out } = await run([...argv, '--json'], cwd)
  expect(code).toBe(0)
  return JSON.parse(out) as SummaryReport
}

/** Each failed test's Markdown section, from its heading to the next. */
function sections(markdown: string): string[] {
  return markdown
    .split(/^(?=## )/m)
    .filter((part) => part.startsWith('## ') && !part.startsWith('## Not '))
}

describe('wdio-trace-summary on one zip', () => {
  it('prints the failed command, its message, the source around it and how to open the trace', async () => {
    const { code, out } = await run([FAILED_WDIO])
    expect(code).toBe(0)
    expect(sections(out)).toHaveLength(1)
    expect(out).toContain(
      '## `asserts the wrong flash message so the run fails`'
    )
    expect(out).toContain('expect.toHaveText')
    expect(out).toContain('Received: "Your username is invalid!x"')
    expect(out).toContain('>13 |     await expect(SecurePage.flashAlert)')
    expect(out).toContain('specs/login-fail.e2e.ts`')
    expect(out).toContain(`\`${SHOW_TRACE} ${FAILED_WDIO}\``)
  })

  it('gives expected and received apart when the assertion recorded them', async () => {
    const { out } = await run(['selenium-mocha-2026-11-10-ee505b9c.zip'])
    expect(out).toContain('- Expected: `"This Is Not The Heading"`')
    expect(out).toContain('- Received: `"Login Page"`')
  })

  it('says a passing trace has no failed test', async () => {
    const { code, out } = await run([PASSED_WDIO])
    expect(code).toBe(0)
    expect(sections(out)).toEqual([])
    expect(out).toContain('No failed test')
  })

  it('prints the same facts as JSON', async () => {
    const report = await json([FAILED_WDIO])
    expect(report.failedTests).toHaveLength(1)
    const [test] = report.failedTests
    expect(test).toMatchObject({
      title: 'asserts the wrong flash message so the run fails',
      trace: FAILED_WDIO,
      open: `${SHOW_TRACE} ${FAILED_WDIO}`,
      failure: { kind: 'action', callId: 'call@6' }
    })
    expect(test!.failure!.source).toContain(
      '>13 |     await expect(SecurePage.flashAlert).toHaveText('
    )
    expect(report.unreadable).toEqual([])
  })

  it('lists the failed requests of the trace', async () => {
    const report = await json(['wdio-mocha-2026-12-10-5d04b624.zip'])
    expect(report.failedTests[0]!.failedRequests).toEqual([
      expect.objectContaining({
        method: 'GET',
        status: 0,
        statusText: 'net::ERR_NAME_NOT_RESOLVED'
      })
    ])
  })

  it("lists the page's console errors", async () => {
    const report = await json(['foreign-runner-2026-12-14-1.65.2.zip'])
    expect(report.failedTests[0]!.consoleErrors).toContain(
      'fixture: an error line'
    )
  })
})

describe.each(fixtures)(
  'wdio-trace-summary on $zipName',
  ({ zipName, manifest }) => {
    it('summarizes each failed action, with the trace it is in', async () => {
      const { code, out } = await run([zipName])
      expect(code).toBe(0)
      expect(sections(out)).toHaveLength(manifest.commands.failed)
      for (const section of sections(out)) {
        expect(section).toContain(`\`${SHOW_TRACE} ${zipName}\``)
      }
      const report = await json([zipName])
      expect(report.failedTests).toHaveLength(manifest.commands.failed)
      expect(report.passedTraces).toEqual(
        manifest.commands.failed ? [] : [zipName]
      )
    })
  }
)

describe('wdio-trace-summary on an output folder with artifacts manifests', () => {
  const dir = path.join(base, 'with-manifest')
  const test = (uid: string, state: string, specFile = 'specs/a.ts') => ({
    uid,
    title: `title of ${uid}`,
    specFile,
    state,
    attempt: 0
  })
  const zip = (zipPath: string, testUids: string[], retained = true) => ({
    kind: 'trace',
    path: zipPath,
    scope: testUids.length > 1 ? 'session' : 'test',
    testUids,
    retained
  })
  put(path.join(dir, 'passing', 'trace.zip'), fixtureBytes(PASSED_WDIO))
  put(path.join(dir, 'failing', 'trace.zip'), fixtureBytes(FAILED_WDIO))
  put(path.join(dir, 'session.zip'), fixtureBytes(SESSION_SELENIUM))
  put(
    path.join(dir, 'devtools-artifacts-s1.json'),
    JSON.stringify({
      manifestVersion: ARTIFACTS_MANIFEST_VERSION,
      sessionId: 's1',
      tests: [
        test('u-pass', 'passed'),
        test('u-fail', 'failed', 'specs/fail.ts'),
        {
          ...test('u-s1', 'failed'),
          title: 'fails on a wrong heading (retain-on-failure target)'
        },
        {
          ...test('u-s2', 'failed'),
          title:
            'times out waiting for an element the page never renders (failed wait target)'
        },
        test('u-dropped', 'failed')
      ],
      artifacts: [
        zip('passing/trace.zip', ['u-pass']),
        zip('failing/trace.zip', ['u-fail']),
        zip('session.zip', ['u-s1', 'u-s2']),
        zip('dropped/trace.zip', ['u-dropped'], false)
      ]
    })
  )

  it('summarizes the failed tests the manifests list, each zip once, and reports one it cannot open', async () => {
    const { code, out } = await run([dir], base)
    expect(code).toBe(0)
    const headings = sections(out).map((section) => section.split('\n')[0])
    expect(headings).toEqual([
      '## `title of u-fail`',
      '## `fails on a wrong heading (retain-on-failure target)`',
      '## `times out waiting for an element the page never renders (failed wait target)`'
    ])
    expect(sections(out)[0]).toContain('`specs/fail.ts`')
    expect(out).not.toContain('title of u-pass')
    expect(out).toContain('kept no trace zip for test u-dropped')
    expect(out).not.toContain('title of u-dropped')
    expect(out).toContain('1 test did not fail')
  })

  it('opens a zip several failed tests share once, and none it cannot find', async () => {
    await run([dir], base)
    expect(opened).toHaveLength(2)
  })

  it('reads a folder given twice once', async () => {
    const report = await json([dir, `${dir}/`], base)
    expect(report.failedTests).toHaveLength(3)
    expect(report.notFailedTests).toBe(1)
    expect(report.unreadable).toHaveLength(1)
  })
})

describe('wdio-trace-summary on a folder with a manifest it cannot read', () => {
  const dir = path.join(base, 'stale-run')
  put(path.join(dir, 'failing', 'trace.zip'), fixtureBytes(FAILED_WDIO))
  put(
    path.join(dir, 'devtools-artifacts-s1.json'),
    JSON.stringify({
      manifestVersion: ARTIFACTS_MANIFEST_VERSION,
      sessionId: 's1',
      tests: [
        {
          uid: 'u-fail',
          title: 'title of u-fail',
          specFile: 'specs/fail.ts',
          state: 'failed',
          attempt: 0
        }
      ],
      artifacts: [
        {
          kind: 'trace',
          path: 'failing/trace.zip',
          scope: 'test',
          testUids: ['u-fail'],
          retained: true
        }
      ]
    })
  )
  put(
    path.join(dir, 'devtools-artifacts-old.json'),
    JSON.stringify({ sessionId: 'old', tests: [], note: 'stale-manifest-text' })
  )

  it('summarizes the tests the other manifests list, and lists the skipped one as not read', async () => {
    const report = await json([dir], base)
    expect(report.failedTests).toHaveLength(1)
    expect(report.unreadable).toEqual([
      {
        trace: 'stale-run/devtools-artifacts-old.json',
        error: 'not an artifacts manifest this reader reads'
      }
    ])
    expect(JSON.stringify(report)).not.toContain('stale-manifest-text')
  })
})

describe('wdio-trace-summary on a test the manifest marks failed whose trace records no failure', () => {
  const dir = path.join(base, 'hook-failure')
  put(path.join(dir, 'hook', 'trace.zip'), fixtureBytes(PASSED_WDIO))
  put(
    path.join(dir, 'devtools-artifacts-s1.json'),
    JSON.stringify({
      manifestVersion: ARTIFACTS_MANIFEST_VERSION,
      sessionId: 's1',
      tests: [
        {
          uid: 'u-hook',
          title: 'fails in its afterEach hook',
          specFile: 'specs/hook.ts',
          state: 'failed',
          attempt: 0
        }
      ],
      artifacts: [
        {
          kind: 'trace',
          path: 'hook/trace.zip',
          scope: 'test',
          testUids: ['u-hook'],
          retained: true
        }
      ]
    })
  )

  it('still gives the test a section, saying no failed command or step was recorded', async () => {
    const { out } = await run([dir], base)
    expect(sections(out)).toHaveLength(1)
    expect(sections(out)[0]).toContain('## `fails in its afterEach hook`')
    expect(sections(out)[0]).toContain('`specs/hook.ts`')
    expect(sections(out)[0]).toContain('No failed command or step was recorded')
    expect(out).not.toContain('No failed test')
    const report = await json([dir], base)
    expect(report.failedTests).toEqual([
      expect.objectContaining({ title: 'fails in its afterEach hook' })
    ])
    expect(report.failedTests[0]!.failure).toBeUndefined()
    expect(report.passedTraces).toEqual([])
  })
})

describe('wdio-trace-summary on failed tests sharing a zip', () => {
  const dir = path.join(base, 'shared-zip')
  const RECORDED = [
    'fails on a wrong heading (retain-on-failure target)',
    'times out waiting for an element the page never renders (failed wait target)'
  ]
  const failed = (uid: string, title: string) => ({
    uid,
    title,
    specFile: 'specs/a.ts',
    state: 'failed',
    attempt: 0
  })
  const shared = (zipPath: string, testUids: string[]) => ({
    kind: 'trace',
    path: zipPath,
    scope: 'session',
    testUids,
    retained: true
  })
  put(path.join(dir, 'session.zip'), fixtureBytes(SESSION_SELENIUM))
  put(path.join(dir, 'hooks.zip'), fixtureBytes(PASSED_WDIO))
  put(
    path.join(dir, 'devtools-artifacts-s1.json'),
    JSON.stringify({
      manifestVersion: ARTIFACTS_MANIFEST_VERSION,
      sessionId: 's1',
      tests: [
        // A runner that reports a full title, whose suite prefix the trace leaves off.
        failed('u-r1', `a suite ${RECORDED[0]!}`),
        failed('u-h1', 'fails in its before hook'),
        failed('u-r2', RECORDED[1]!),
        failed('u-beside', 'fails in a hook beside recorded failures'),
        failed('u-h2', 'fails in its after hook')
      ],
      artifacts: [
        shared('session.zip', ['u-r1', 'u-r2', 'u-beside']),
        shared('hooks.zip', ['u-h1', 'u-h2'])
      ]
    })
  )

  it('gives every failed test a section, opening each zip once', async () => {
    const { out } = await run([dir], base)
    expect(sections(out).map((section) => section.split('\n')[0])).toEqual([
      ...RECORDED.map((title) => `## \`${title}\``),
      '## `fails in a hook beside recorded failures`',
      '## `fails in its before hook`',
      '## `fails in its after hook`'
    ])
    expect(opened).toHaveLength(2)
    const report = await json([dir], base)
    expect(
      report.failedTests.map((test) => test.failure === undefined)
    ).toEqual([false, false, true, true, true])
    expect(report.passedTraces).toEqual([])
  })

  it('releases each zip before opening the next, so one trace at a time is in memory', async () => {
    await run([dir], base)
    expect(heldAtOpen).toEqual([0, 0])
  })
})

describe('wdio-trace-summary --json on many passing and unreadable traces', () => {
  const dir = path.join(base, 'long-lists')
  for (let at = 0; at < 8; at++) {
    put(
      path.join(dir, `${'p'.repeat(120)}-${at}`, 'trace.zip'),
      fixtureBytes(PASSED_WDIO)
    )
    put(path.join(dir, `${'b'.repeat(120)}-${at}`, 'broken.zip'), 'not a zip')
  }

  it('counts the lists rather than exceed --max-total-chars', async () => {
    const { out } = await run(
      [dir, '--json', '--max-total-chars', '1000'],
      base
    )
    expect(out.length).toBeLessThanOrEqual(1_000)
    const report = JSON.parse(out) as SummaryReport
    expect(report.passedTraces).toEqual([])
    expect(report.omittedPassedTraces).toBe(8)
    expect(report.unreadable).toEqual([])
    expect(report.omittedUnreadable).toBe(8)
  })

  it('lists them in full when they fit', async () => {
    const report = await json([dir], base)
    expect(report.passedTraces).toHaveLength(8)
    expect(report.unreadable).toHaveLength(8)
    expect(report.omittedPassedTraces).toBeUndefined()
  })
})

describe('wdio-trace-summary on a folder without manifests', () => {
  const dir = path.join(base, 'python-run')
  put(path.join(dir, 'a', 'trace.zip'), fixtureBytes(PASSED_PYTHON))
  put(path.join(dir, 'b', 'trace.zip'), fixtureBytes(FAILED_NIGHTWATCH))
  put(path.join(dir, 'c', 'broken.zip'), 'not a zip')
  fs.symlinkSync(
    path.join(FIXTURE_DIR, FAILED_WDIO),
    path.join(dir, 'linked.zip')
  )

  it('summarizes every failing zip under it, and reports an unreadable one without failing', async () => {
    const report = await json([dir], base)
    expect(report.failedTests.map((test) => test.trace)).toEqual([
      'python-run/b/trace.zip'
    ])
    expect(report.passedTraces).toEqual(['python-run/a/trace.zip'])
    expect(report.unreadable).toEqual([
      {
        trace: 'python-run/linked.zip',
        error: expect.stringContaining('symbolic link')
      },
      {
        trace: 'python-run/c/broken.zip',
        error: expect.stringContaining('Not a zip archive')
      }
    ])
  })
})

describe('wdio-trace-summary input it cannot read', () => {
  it('reports a missing path and exits 0', async () => {
    const { code, out } = await run(['no-such-run/'])
    expect(code).toBe(0)
    expect(out).toContain('## Not read')
    expect(out).toContain('no-such-run/')
  })

  it('refuses a URL without fetching it', async () => {
    const report = await json(['https://ci.example.com/trace.zip'])
    expect(report.unreadable[0]!.error).toContain('reads local files only')
  })

  it('prints its usage for --help and exits 0', async () => {
    const { code, out } = await run(['--help'])
    expect(code).toBe(0)
    expect(out).toContain('Usage: wdio-trace-summary')
  })

  it('sends its usage to stderr and exits 2 for no path, a bad value or an unknown option', async () => {
    for (const argv of [
      [],
      ['--max-chars', '10', FAILED_WDIO],
      ['--no-such-option', FAILED_WDIO]
    ]) {
      const { code, out, err } = await run(argv)
      expect(code).toBe(2)
      expect(out).toBe('')
      expect(err).toContain('Usage: wdio-trace-summary')
    }
  })
})

const START = 1_700_000_000_000
const ORIGIN = 'http://127.0.0.1:4567'
const FIELD = '#login-key'
const PASSWORD = 'hunter2-Correct'
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.payload.signature'

function row(at: number, fields: Partial<CommandLog>): CommandLog {
  return {
    command: 'click',
    args: [],
    startTime: START + at,
    timestamp: START + at + 50,
    ...fields
  } as CommandLog
}

async function writtenRun(name: string, trace: WrittenRun): Promise<string> {
  return put(path.join(base, 'written', name), await writtenZip(trace))
}

describe('wdio-trace-summary masking', () => {
  const login = writtenRun('login.zip', {
    startTime: START,
    mutations: [
      {
        type: 'childList',
        addedNodes: [
          { type: 'input', props: { type: 'password', id: 'login-key' } }
        ],
        removedNodes: [],
        timestamp: START + 50
      }
    ],
    sources: {
      '/spec.ts': [
        "it('logs in', async () => {",
        "  await $('#username').setValue('tomsmith')",
        `  await $('${FIELD}').setValue('${PASSWORD}')`,
        "  await expect(request).toHaveHeaders({ Authorization: 'x' })",
        '})'
      ].join('\n')
    },
    commands: [
      row(100, {
        command: 'setValue',
        selector: FIELD,
        args: [FIELD, PASSWORD],
        callSource: '/spec.ts:3:24'
      }),
      row(300, {
        command: 'assert.deepEqual',
        title: 'assert.deepEqual(request, expected)',
        args: [],
        error: {
          name: 'AssertionError',
          message: `Expected the request for ${PASSWORD} to carry the header`
        },
        result: {
          passed: false,
          expected: { headers: { Authorization: 'Bearer expected' } },
          actual: {
            headers: { Authorization: `Bearer ${TOKEN}`, Cookie: 'sid=1' }
          }
        },
        callSource: '/spec.ts:4:22'
      })
    ],
    consoleLogs: [
      {
        type: 'error',
        args: [`login rejected for ${PASSWORD}`],
        timestamp: START + 200,
        source: 'browser'
      }
    ],
    networkRequests: [
      {
        id: 'login',
        url: `${ORIGIN}/api/login?key=${PASSWORD}`,
        method: 'POST',
        type: 'fetch',
        startTime: START + 150,
        timestamp: START + 150,
        endTime: START + 180,
        status: 401,
        statusText: 'Unauthorized'
      }
    ]
  })

  it('masks a typed password and credential headers in Markdown and JSON', async () => {
    const zipPath = await login
    for (const argv of [[zipPath], [zipPath, '--json']]) {
      const { out } = await run(argv, base)
      expect(out).toContain(REDACTED_SECRET)
      expect(out).not.toContain(PASSWORD)
      expect(out).not.toContain(TOKEN)
      expect(out).not.toContain('sid=1')
    }
    const { out } = await run([zipPath], base)
    expect(out).toContain(`login rejected for ${REDACTED_SECRET}`)
    expect(out).toContain(`/api/login?key=${REDACTED_SECRET}`)
  })
})

describe('wdio-trace-summary size', () => {
  const huge = writtenRun('huge.zip', {
    startTime: START,
    sources: {
      '/spec.ts': Array.from({ length: 40 }, () => 'z'.repeat(5_000)).join('\n')
    },
    commands: [
      row(100, {
        command: 'assert.equal',
        title: `assert.equal(${'t'.repeat(5_000)})`,
        args: ['a'.repeat(10_000)],
        error: { name: 'AssertionError', message: 'm'.repeat(50_000) },
        result: {
          passed: false,
          expected: 'e'.repeat(20_000),
          actual: 'r'.repeat(20_000)
        },
        callSource: '/spec.ts:20:1'
      })
    ],
    consoleLogs: Array.from({ length: 300 }, (_, at) => ({
      type: 'error' as const,
      args: [`${at} ${'c'.repeat(2_000)}`],
      timestamp: START + 120,
      source: 'browser' as const
    })),
    networkRequests: Array.from({ length: 300 }, (_, at) => ({
      id: `r${at}`,
      url: `${ORIGIN}/${'u'.repeat(1_000)}/${at}`,
      method: 'GET',
      type: 'fetch',
      startTime: START + 110,
      timestamp: START + 110,
      endTime: START + 115,
      status: 500
    }))
  })

  it('keeps each failed test within --max-chars', async () => {
    const zipPath = await huge
    for (const [argv, cap] of [
      [[zipPath], 4_000],
      [[zipPath, '--max-chars', '1000'], 1_000],
      [[zipPath, '--max-chars', '9000'], 9_000]
    ] as const) {
      const { out } = await run([...argv], base)
      const [section] = sections(out)
      expect(section!.length).toBeLessThanOrEqual(cap)
      expect(section).toContain('## ')
    }
  })
})

describe('wdio-trace-summary total size', () => {
  const many = writtenRun('many.zip', {
    startTime: START,
    commands: Array.from({ length: 40 }, (_, at) =>
      row(100 * (at + 1), {
        command: 'click',
        title: `Element.click("#button-${at}")`,
        error: {
          name: 'Error',
          message: `click ${at} failed ${'x'.repeat(200)}`
        }
      })
    )
  })

  const wide = writtenRun('wide.zip', {
    startTime: START,
    commands: Array.from({ length: 40 }, (_, at) =>
      row(100 * (at + 1), {
        command: 'click',
        title: `Element.click("#ボタン-${at}")`,
        error: {
          name: 'Error',
          message: `クリック ${at} 失敗 ${'😀失'.repeat(100)}`
        }
      })
    )
  })

  it('stops at --max-total-chars, saying how many failed tests it left out', async () => {
    const zipPath = await many
    const { out } = await run([zipPath, '--max-total-chars', '5000'], base)
    expect(out.length).toBeLessThanOrEqual(5_000)
    const shown = sections(out).length
    expect(shown).toBeGreaterThan(0)
    expect(out).toContain(`and ${40 - shown} more failed tests not shown`)
    const report = await json([zipPath, '--max-total-chars', '5000'], base)
    expect(JSON.stringify(report, null, 2).length).toBeLessThanOrEqual(5_000)
    expect(report.failedTests.length + report.omittedFailedTests!).toBe(40)
  })

  it('counts --max-total-chars in UTF-8 bytes, as GitHub limits a job summary', async () => {
    const zipPath = await wide
    const { out } = await run([zipPath, '--max-total-chars', '5000'], base)
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(5_000)
    expect(sections(out).length).toBeGreaterThan(0)
    expect(out).not.toMatch(LONE_SURROGATE)
    const { out: text } = await run(
      [zipPath, '--json', '--max-total-chars', '5000'],
      base
    )
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(5_000)
    expect(
      (JSON.parse(text) as SummaryReport).failedTests.length
    ).toBeGreaterThan(0)
  })

  it('shows every failed test within the default total', async () => {
    const { out } = await run([await many], base)
    expect(sections(out)).toHaveLength(40)
    expect(out).not.toContain('more failed tests not shown')
  })
})
