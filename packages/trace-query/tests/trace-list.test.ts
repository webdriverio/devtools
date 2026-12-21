import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  ARTIFACTS_MANIFEST_VERSION,
  REDACTED_SECRET,
  TraceType
} from '@wdio/devtools-shared'
import { exportTraceZip } from '@wdio/devtools-trace/trace-exporter'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { MAX_LISTED_ZIPS } from '../src/constants.js'
import { openTrace } from '../src/open-trace.js'
import { listTraces } from '../src/trace-list.js'
import { fixtureBytes } from './traces.js'

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tq-list-')))
const root = path.join(base, 'root')
const run = path.join(root, 'run')
const python = path.join(root, 'python')
const mixed = path.join(root, 'mixed')
const many = path.join(root, 'many')
const escaped = path.join(root, 'escaped')
const outside = path.join(base, 'outside')
const OPTIONS = { allowedRoots: [root] }

const PYTHON_ZIP = 'python-pytest-2026-11-10-ee505b9c.zip'
const NIGHTWATCH_ZIP = 'nightwatch-bdd-2026-11-10-ee505b9c.zip'
const TRACE_ID = '4bf92f3577b34da6a3ce929d0e0e4736'

function put(file: string, bytes: Uint8Array | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, bytes)
}

function attempt(n: number, state: string, final?: boolean) {
  return {
    attempt: n,
    state,
    startTime: n + 1,
    traceId: TRACE_ID,
    spanId: `00f067aa0ba902b${n}`,
    ...(final ? { final } : {})
  }
}

function test(uid: string, fields: Record<string, unknown> = {}) {
  return {
    uid,
    title: `title of ${uid}`,
    specFile: 'specs/login.ts',
    state: 'passed',
    attempt: 0,
    ...fields
  }
}

function zip(
  zipPath: string,
  testUids: string[],
  key: string,
  retained = true
) {
  return {
    kind: 'trace',
    path: zipPath,
    scope: 'test',
    key,
    testUids,
    retained
  }
}

function manifest(sessionId: string, tests: unknown[], artifacts: unknown[]) {
  put(
    path.join(run, `devtools-artifacts-${sessionId}.json`),
    JSON.stringify({
      manifestVersion: ARTIFACTS_MANIFEST_VERSION,
      sessionId,
      tests,
      artifacts
    })
  )
}

manifest(
  's1',
  [
    test('u-pass'),
    test('u-flaky', {
      attempt: 1,
      attempts: [attempt(0, 'failed'), attempt(1, 'passed', true)]
    }),
    test('u-fail', { state: 'failed' }),
    test('u-dropped'),
    test('u-unfinished', { state: undefined })
  ],
  [
    zip('pass/trace.zip', ['u-pass'], 'u-pass'),
    zip('flaky/trace.zip', ['u-flaky'], 'u-flaky'),
    zip('flaky-retry1/trace.zip', ['u-flaky'], 'u-flaky-retry1'),
    zip('fail/trace.zip', ['u-fail'], 'u-fail'),
    zip('dropped/trace.zip', ['u-dropped'], 'u-dropped', false)
  ]
)
manifest(
  's2',
  [test('u-fail', { state: 'failed', specFile: 'specs/b.ts' })],
  [zip('b/trace.zip', ['u-fail'], 'u-fail')]
)
put(
  path.join(escaped, 'devtools-artifacts-e.json'),
  JSON.stringify({
    manifestVersion: ARTIFACTS_MANIFEST_VERSION,
    sessionId: 'e',
    tests: [test('u-out')],
    artifacts: [zip('../outside/trace.zip', ['u-out'], 'u-out')]
  })
)
for (const dir of ['pass', 'flaky', 'flaky-retry1', 'fail', 'b']) {
  put(path.join(run, dir, 'trace.zip'), fixtureBytes(NIGHTWATCH_ZIP))
}
put(
  path.join(many, 'devtools-artifacts-m.json'),
  JSON.stringify({
    manifestVersion: ARTIFACTS_MANIFEST_VERSION,
    sessionId: 'm',
    tests: Array.from({ length: 30 }, (_, i) =>
      test(`u-${i}`, i % 7 ? {} : { state: 'failed' })
    ),
    artifacts: []
  })
)
put(path.join(python, 'one', 'trace.zip'), fixtureBytes(PYTHON_ZIP))
put(path.join(python, 'two', 'trace.zip'), fixtureBytes(PYTHON_ZIP))
put(path.join(mixed, 'a-python.zip'), fixtureBytes(PYTHON_ZIP))
put(path.join(mixed, 'b-nightwatch.zip'), fixtureBytes(NIGHTWATCH_ZIP))
put(path.join(outside, 'devtools-artifacts-x.json'), '{}')

const stale = path.join(root, 'stale')
const staleOnly = path.join(root, 'stale-only')
put(
  path.join(stale, 'devtools-artifacts-s1.json'),
  JSON.stringify({
    manifestVersion: ARTIFACTS_MANIFEST_VERSION,
    sessionId: 's1',
    tests: [test('u-pass')],
    artifacts: []
  })
)
// An older run's manifest: no version, and text a reason must not repeat.
for (const dir of [stale, staleOnly]) {
  put(
    path.join(dir, 'devtools-artifacts-old.json'),
    JSON.stringify({ sessionId: 'old', tests: [], note: 'stale-manifest-text' })
  )
}
put(path.join(staleOnly, 'one.zip'), fixtureBytes(PYTHON_ZIP))

afterAll(() => fs.rmSync(base, { recursive: true, force: true }))

describe('listTraces over artifacts manifests', () => {
  it('lists every test with its outcome, attempts and zip, failed first', async () => {
    const page = await listTraces(run, OPTIONS)
    expect(page.total).toBe(6)
    expect(page.nextCursor).toBeUndefined()
    expect(page.items).toEqual([
      {
        uid: 'u-fail',
        title: 'title of u-fail',
        specFile: 'specs/login.ts',
        sessionId: 's1',
        outcome: 'failed',
        attempts: 1,
        zip: 'fail/trace.zip'
      },
      {
        uid: 'u-fail',
        title: 'title of u-fail',
        specFile: 'specs/b.ts',
        sessionId: 's2',
        outcome: 'failed',
        attempts: 1,
        zip: 'b/trace.zip'
      },
      expect.objectContaining({ uid: 'u-pass', outcome: 'passed' }),
      expect.objectContaining({
        uid: 'u-flaky',
        outcome: 'passed',
        attempts: 2,
        zip: 'flaky-retry1/trace.zip'
      }),
      expect.not.objectContaining({ zip: expect.anything() }),
      expect.objectContaining({ uid: 'u-unfinished', outcome: 'unknown' })
    ])
    expect(page.items[4]!.uid).toBe('u-dropped')
  })

  it('names each test as the target openTrace takes', async () => {
    const [first] = (await listTraces(run, OPTIONS)).items
    const opened = await openTrace(run, OPTIONS, {
      uid: first!.uid!,
      specFile: first!.specFile,
      sessionId: first!.sessionId
    })
    expect(opened.source).toBe(path.join(run, first!.zip!))
  })

  it('masks what the patterns name in a title, and leaves the identifiers a caller passes back', async () => {
    const redactPatterns = { text: ['title of', 'u-fail'] }
    const [first] = (await listTraces(run, { ...OPTIONS, redactPatterns }))
      .items
    expect(first).toMatchObject({
      uid: 'u-fail',
      title: `${REDACTED_SECRET} ${REDACTED_SECRET}`
    })
    const raw = await listTraces(run, {
      ...OPTIONS,
      redact: false,
      redactPatterns
    })
    expect(raw.items[0]!.title).toBe('title of u-fail')
  })

  it('refuses a pattern openTrace would refuse, before reading the manifests', async () => {
    await expect(
      listTraces(run, { ...OPTIONS, redactPatterns: { text: ['abc'] } })
    ).rejects.toThrow('redactPatterns.text[0] is shorter than 4 characters')
  })

  it('keeps a long uid whole and cuts only the title', async () => {
    const dir = path.join(root, 'long')
    const uid = `u-${'x'.repeat(150)}`
    put(
      path.join(dir, 'devtools-artifacts-l.json'),
      JSON.stringify({
        manifestVersion: ARTIFACTS_MANIFEST_VERSION,
        sessionId: 'l',
        tests: [test(uid, { title: 'y'.repeat(400) })],
        artifacts: []
      })
    )
    const [item] = (await listTraces(dir, OPTIONS, { maxChars: 1_000 })).items
    expect(item!.uid).toBe(uid)
    expect(item!.title!.length).toBeLessThan(400)
  })

  it('pages within the budget, every test once', async () => {
    const pages = await allPagesOf(many, 1_000)
    expect(pages.length).toBeGreaterThan(1)
    for (const page of pages) {
      expect(JSON.stringify(page).length).toBeLessThanOrEqual(1_000)
    }
    const items = pages.flatMap((page) => page.items)
    expect(items).toEqual((await listTraces(many, OPTIONS)).items)
    expect(items.slice(0, 6).map((item) => item.uid)).toEqual([
      'u-0',
      'u-7',
      'u-14',
      'u-21',
      'u-28',
      'u-1'
    ])
  })

  it('cuts a long title so every page fits', async () => {
    const dir = path.join(root, 'long')
    put(
      path.join(dir, 'devtools-artifacts-l.json'),
      JSON.stringify({
        manifestVersion: ARTIFACTS_MANIFEST_VERSION,
        sessionId: 'l',
        tests: [test('u-long', { title: 'x'.repeat(5_000) })],
        artifacts: []
      })
    )
    const page = await listTraces(dir, { ...OPTIONS }, { maxChars: 1_000 })
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(1_000)
    expect(page.items[0]!.title).toMatch(/… \(cut, 5000 chars\)$/)
  })
  it('refuses a test whose whole identifiers overrun the budget, naming the budget that fits', async () => {
    const dir = path.join(root, 'long-spec')
    const specFile = `specs/${'s'.repeat(1_000)}.ts`
    put(
      path.join(dir, 'devtools-artifacts-l.json'),
      JSON.stringify({
        manifestVersion: ARTIFACTS_MANIFEST_VERSION,
        sessionId: 'l',
        tests: [test('u-long-spec', { specFile })],
        artifacts: []
      })
    )
    const refusal = await listTraces(dir, OPTIONS, { maxChars: 1_000 }).then(
      () => '',
      (error: Error) => error.message
    )
    expect(refusal).toMatch(
      /^A test's uid, specFile, sessionId or zip does not fit maxChars 1000; ask with a maxChars of at least \d+$/
    )
    const needed = Number(/\d+$/.exec(refusal)![0])
    const page = await listTraces(dir, OPTIONS, { maxChars: needed })
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(needed)
    expect(page.items[0]!.specFile).toBe(specFile)
  })
})

describe('listTraces over a manifest it cannot read', () => {
  const SKIPPED = {
    manifest: 'devtools-artifacts-old.json',
    outcome: 'unreadable',
    reason: 'not an artifacts manifest this reader reads'
  }

  it('lists the tests the other manifests record, and the skipped one by name', async () => {
    const page = await listTraces(stale, OPTIONS)
    expect(page.items).toEqual([
      expect.objectContaining({ uid: 'u-pass', outcome: 'passed' }),
      SKIPPED
    ])
    expect(JSON.stringify(page)).not.toContain('stale-manifest-text')
  })

  it('reads the zips of a folder whose only manifest it cannot read', async () => {
    const page = await listTraces(staleOnly, OPTIONS)
    expect(page.items.at(-1)).toEqual(SKIPPED)
    expect(
      page.items.slice(0, -1).every((item) => item.zip === 'one.zip')
    ).toBe(true)
  })
})

describe('listTraces over a manifest naming a zip outside the folder', () => {
  it('leaves the zip out', async () => {
    const [entry] = (await listTraces(escaped, OPTIONS)).items
    expect(entry).toEqual(expect.objectContaining({ uid: 'u-out' }))
    expect(entry).not.toHaveProperty('zip')
  })
})

describe('listTraces over a folder of zips without a manifest', () => {
  it('reads each test and its outcome from the rows of a Python zip', async () => {
    const page = await listTraces(python, OPTIONS)
    expect(page.total).toBe(6)
    expect(page.items.slice(0, 3)).toEqual([
      {
        title: 'test_logs_in_with_valid_credentials',
        callId: 'call@1',
        outcome: 'passed',
        zip: path.join('one', 'trace.zip')
      },
      {
        title: 'test_rejects_invalid_credentials',
        callId: 'call@17',
        outcome: 'passed',
        zip: path.join('one', 'trace.zip')
      },
      {
        title: 'test_the_login_page_loads',
        callId: 'call@28',
        outcome: 'passed',
        zip: path.join('one', 'trace.zip')
      }
    ])
    expect(page.items[3]!.zip).toBe(path.join('two', 'trace.zip'))
  })

  it('lists the failed test of another zip first', async () => {
    const { items } = await listTraces(mixed, OPTIONS)
    expect(items[0]).toEqual({
      title: 'fails on a wrong flash message (retain-on-failure target)',
      callId: 'call@15',
      outcome: 'failed',
      zip: 'b-nightwatch.zip'
    })
    expect(items.map((item) => item.outcome)).toEqual([
      'failed',
      'passed',
      'passed',
      'passed',
      'passed',
      'passed'
    ])
  })

  it('lists a zip that records no tests as one entry, by its own outcome', async () => {
    const dir = path.join(root, 'untitled')
    put(path.join(dir, 'trace.zip'), await treelessZip())
    expect((await listTraces(dir, OPTIONS)).items).toEqual([
      { outcome: 'failed', zip: 'trace.zip' }
    ])
  })

  it('masks a typed password in a title read from the zip', async () => {
    const dir = path.join(root, 'secret')
    put(path.join(dir, 'trace.zip'), await treelessZip('hunter2-Correct'))
    const [entry] = (await listTraces(dir, OPTIONS)).items
    expect(entry!.title).toBe(`logs in with ${REDACTED_SECRET}`)
  })
})

describe('listTraces over zips it cannot read', () => {
  it('lists a zip that is not one as unreadable, and the others as usual', async () => {
    const dir = path.join(root, 'broken')
    put(path.join(dir, 'a.zip'), fixtureBytes(PYTHON_ZIP))
    put(path.join(dir, 'b.zip'), 'not a zip')
    const { items, total } = await listTraces(dir, OPTIONS)
    expect(total).toBe(4)
    expect(items[3]).toEqual({
      zip: 'b.zip',
      outcome: 'unreadable',
      reason: 'Not a zip archive'
    })
  })

  it('lists a half-written zip as unreadable', async () => {
    const dir = path.join(root, 'half')
    const whole = fixtureBytes(PYTHON_ZIP)
    put(path.join(dir, 'trace.zip'), whole.subarray(0, whole.length / 2))
    const { items } = await listTraces(dir, OPTIONS)
    expect(items).toEqual([
      { zip: 'trace.zip', outcome: 'unreadable', reason: expect.any(String) }
    ])
  })

  it('says why without quoting what the zip holds', async () => {
    const dir = path.join(root, 'garbled')
    const entries = unzipSync(fixtureBytes(PYTHON_ZIP))
    entries['trace.trace'] = strToU8('SECRET-CONTENT-1234 not json')
    put(path.join(dir, 'trace.zip'), zipSync(entries))
    const [entry] = (await listTraces(dir, OPTIONS)).items
    expect(entry!.outcome).toBe('unreadable')
    expect(entry!.reason).not.toContain('SECRET')
    expect(entry!.reason!.length).toBeLessThanOrEqual(100)
  })
  it('says why without quoting an entry name the zip chose', async () => {
    const dir = path.join(root, 'named')
    const name = 'SECRET-ENTRY-NAME'
    const bytes = zipSync({
      ...unzipSync(fixtureBytes(PYTHON_ZIP)),
      [name]: strToU8('x')
    })
    // The central directory names the entry last: declare a size it does not have.
    const header = Buffer.from(bytes).lastIndexOf(name) - 46
    new DataView(bytes.buffer, bytes.byteOffset).setUint32(header + 24, 2, true)
    put(path.join(dir, 'trace.zip'), bytes)
    const [entry] = (await listTraces(dir, OPTIONS)).items
    expect(entry).toEqual({
      zip: 'trace.zip',
      outcome: 'unreadable',
      reason: 'An entry in it cannot be read'
    })
  })
})

describe('listTraces refusals', () => {
  it('refuses a folder with more zips than a listing opens, asking for a subfolder', async () => {
    const dir = path.join(root, 'crowded')
    for (let i = 0; i <= MAX_LISTED_ZIPS; i++) {
      put(path.join(dir, `${i}.zip`), '')
    }
    await expect(listTraces(dir, OPTIONS)).rejects.toThrow(
      `holds ${MAX_LISTED_ZIPS + 1} trace zips, more than the ${MAX_LISTED_ZIPS} a listing opens; list a subfolder`
    )
  })

  it('refuses a folder outside the allowed roots', async () => {
    await expect(listTraces(outside, OPTIONS)).rejects.toThrow(
      'outside the allowed roots'
    )
  })

  it('refuses every folder when no root is allowed', async () => {
    await expect(listTraces(run)).rejects.toThrow(
      'no allowed root is configured'
    )
  })

  it('refuses a zip, which openTrace opens', async () => {
    await expect(
      listTraces(path.join(mixed, 'a-python.zip'), OPTIONS)
    ).rejects.toThrow('is not a folder')
  })

  it('refuses a cursor from another folder', async () => {
    const { nextCursor } = await listTraces(many, OPTIONS, { maxChars: 1_000 })
    expect(nextCursor).toBeDefined()
    await expect(
      listTraces(python, OPTIONS, { maxChars: 1_000, cursor: nextCursor })
    ).rejects.toThrow('belongs to a different listing')
  })

  it('refuses a budget below the minimum', async () => {
    await expect(listTraces(run, OPTIONS, { maxChars: 999 })).rejects.toThrow(
      'maxChars must be at least 1000'
    )
  })
})

async function allPagesOf(dir: string, maxChars: number) {
  const pages = [await listTraces(dir, OPTIONS, { maxChars })]
  while (pages[pages.length - 1]!.nextCursor !== undefined) {
    const cursor = pages[pages.length - 1]!.nextCursor
    pages.push(await listTraces(dir, OPTIONS, { maxChars, cursor }))
  }
  return pages
}

/** A zip of rows with no test tree; with a password, one test titled with what was typed into a password field. */
async function treelessZip(password?: string): Promise<Uint8Array> {
  const start = 1_700_000_000_000
  const commands = password
    ? [
        {
          command: 'setValue',
          args: ['#password', password],
          selector: '#password',
          startTime: start + 10,
          timestamp: start + 20,
          testUid: 't1'
        }
      ]
    : [
        {
          command: 'click',
          args: [],
          startTime: start + 10,
          timestamp: start + 20,
          error: { name: 'Error', message: 'boom' }
        }
      ]
  const zip = await exportTraceZip(
    {
      mutations: [],
      logs: [],
      consoleLogs: [],
      networkRequests: [],
      commands,
      sources: {},
      metadata: { type: TraceType.Testrunner, sessionId: 'abc12345' }
    },
    {
      sessionId: 'abc12345',
      wallTimeOverride: start,
      testMetadata: password
        ? new Map([
            [
              't1',
              {
                title: `logs in with ${password}`,
                specFile: '/spec.ts',
                ancestry: []
              }
            ]
          ])
        : undefined
    }
  )
  return new Uint8Array(zip)
}
