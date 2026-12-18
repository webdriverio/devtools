import { strToU8, zipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'

import type * as DomSnapshotText from '../src/dom-snapshot-text.js'
import { SCREENSHOT_URL_ORIGIN } from '../src/trace-reader-constants.js'
import { parseTraceZip } from '../src/trace-reader.js'

vi.mock('../src/dom-snapshot-text.js', async (importActual) => {
  const actual = await importActual<typeof DomSnapshotText>()
  return {
    ...actual,
    domSnapshotText: (...args: Parameters<typeof actual.domSnapshotText>) => {
      if (args[1]?.includes('throws')) {
        throw new Error('a capture this test makes fail')
      }
      return actual.domSnapshotText(...args)
    }
  }
})

const WALL = 1_700_000_000_000
const CUT_NOTE = /^ {2}statictext "The page was cut/m

function pageHtml(heading: string) {
  return ['HTML', {}, ['BODY', {}, ['H1', {}, heading]]]
}

interface CaptureOptions {
  html?: unknown
  isMainFrame?: boolean
  frameUrl?: string
  resourceOverrides?: unknown
}

function capture(
  callId: string,
  pageId: string,
  at: number,
  options: CaptureOptions = {}
) {
  return {
    type: 'frame-snapshot',
    snapshot: {
      callId,
      pageId,
      frameId: `frame-of-${pageId}`,
      frameUrl: options.frameUrl ?? `https://x.test/${pageId}`,
      isMainFrame: options.isMainFrame ?? true,
      snapshotName: `after@${callId}`,
      wallTime: WALL + at + 10,
      html: options.html ?? pageHtml(`Page ${pageId}`),
      ...(options.resourceOverrides
        ? { resourceOverrides: options.resourceOverrides }
        : {})
    }
  }
}

/** An action another tool recorded on `pageId`, with a DOM capture after it unless `options` is false. */
function action(
  callId: string,
  pageId: string,
  at: number,
  options: CaptureOptions | false = {}
) {
  return [
    {
      type: 'before',
      callId,
      startTime: at,
      class: 'Frame',
      method: 'click',
      pageId
    },
    { type: 'after', callId, endTime: at + 10 },
    ...(options ? [capture(callId, pageId, at, options)] : [])
  ]
}

function openTrace(events: unknown[], files: Record<string, string> = {}) {
  const zip = zipSync({
    'trace.trace': strToU8(
      [{ type: 'context-options', wallTime: WALL, monotonicTime: 0 }, ...events]
        .map((e) => JSON.stringify(e))
        .join('\n')
    ),
    ...Object.fromEntries(
      Object.entries(files).map(([name, text]) => [name, strToU8(text)])
    )
  })
  const data = parseTraceZip(zip)
  const text = (callId: string) =>
    data.trace.commands.find((c) => c.callId === callId)?.snapshotText
  return { data, text }
}

/** A table page of `rows` rows, nine nodes a row. */
function tablePage(rows: number) {
  const row = (at: number) => [
    'TR',
    {},
    ['TD', {}, `Item ${at % 20}`],
    ['TD', {}, ['BUTTON', { class: 'btn' }, 'Edit']],
    ['TD', {}, ['A', { href: '#' }, 'Open']]
  ]
  const body = [
    'TABLE',
    {},
    ['TBODY', {}, ...Array.from({ length: rows }, (_, at) => row(at))]
  ]
  return ['HTML', {}, ['HEAD', {}, ['TITLE', {}, 'Table']], ['BODY', {}, body]]
}

describe('page text of a trace another tool wrote', () => {
  it('shows an action with no capture of its own the latest earlier capture of its own page', () => {
    const { data, text } = openTrace([
      ...action('call@1', 'page@a', 100),
      ...action('call@2', 'page@b', 200),
      ...action('call@3', 'page@a', 300, false)
    ])
    expect(text('call@2')).toContain('heading[1] "Page page@b"')
    expect(text('call@3')).toContain('heading[1] "Page page@a"')
    expect(data.snapshotSources?.['call@3']?.ownerCallId).toBe('call@1')
  })

  it('leaves out a capture of a frame that is not the main one, naming the capture shown as the source', () => {
    const { data, text } = openTrace([
      ...action('call@1', 'page@a', 100),
      ...action('call@2', 'page@a', 200, {
        isMainFrame: false,
        html: pageHtml('Inside a frame')
      })
    ])
    expect(text('call@2')).toContain('heading[1] "Page page@a"')
    expect(text('call@2')).not.toContain('Inside a frame')
    expect(data.snapshotSources?.['call@2']).toEqual({
      timestamp: WALL + 110,
      ownerCallId: 'call@1'
    })
  })

  it("shows devtools' own page text when a zip mixes its captures with another tool's", () => {
    const own = capture('call@1', 'page@a', 100, {
      html: ['HTML', {}, ['BODY', {}]],
      resourceOverrides: [{ url: `${SCREENSHOT_URL_ORIGIN}/1`, sha1: 'abc' }]
    })
    const { text } = openTrace([...action('call@1', 'page@a', 100), own], {
      [`resources/page@a-${own.snapshot.wallTime}-snapshot.txt`]:
        '[Page: Own]\n  button "Own capture"'
    })
    expect(text('call@1')).toContain('button "Own capture"')
    expect(text('call@1')).not.toContain('Page page@a')
  })

  it('puts the page address on its header line only, whatever it holds', () => {
    const { text } = openTrace([
      ...action('call@1', 'page@a', 100, {
        frameUrl: 'https://x.test/\n  button "Fake"'
      })
    ])
    const lines = text('call@1')!.split('\n')
    expect(lines[0]).toMatch(/ https:\/\/x\.test\/ button "Fake"\]$/)
    expect(lines.slice(1).join('\n')).not.toContain('Fake')
  })

  it('opens a trace whose page text cannot be built, showing that capture as cut', () => {
    const { data, text } = openTrace([
      ...action('call@1', 'page@a', 100, { frameUrl: 'https://x.test/throws' }),
      ...action('call@2', 'page@b', 200)
    ])
    expect(data.trace.commands).toHaveLength(2)
    expect(text('call@1')).toMatch(CUT_NOTE)
    expect(text('call@2')).toContain('heading[1] "Page page@b"')
  })

  it('opens a trace whose page text would be longer than a string can hold', () => {
    const big = ['HTML', {}, ['BODY', {}, ['P', {}, 'y'.repeat(1_000_000)]]]
    const references = Array.from({ length: 2000 }, () => [[1, 0]])
    const huge = ['HTML', {}, ['BODY', {}, ['DIV', {}, ...references]]]
    const { data, text } = openTrace([
      ...action('call@1', 'page@a', 100, { html: big }),
      ...action('call@2', 'page@a', 200, { html: huge })
    ])
    expect(data.trace.commands).toHaveLength(2)
    expect(text('call@2')).toContain('statictext "yyy')
    expect(text('call@2')).not.toMatch(CUT_NOTE)
  }, 60_000)

  it('builds the text of a page captured again unchanged once', () => {
    const rows = 2000
    // Post-order over the page: each row's nine nodes, then TBODY, TABLE, BODY, and the title's three before them.
    const root = rows * 9 + 6
    const events = Array.from({ length: 300 }, (_, at) =>
      action(`call@${at}`, 'page@a', at * 100, {
        html: at === 0 ? tablePage(rows) : [[at, root]]
      })
    ).flat()
    const started = performance.now()
    const { text } = openTrace(events)
    expect(performance.now() - started).toBeLessThan(2000)
    expect(text('call@299')).toBe(text('call@0'))
    expect(text('call@299')).toContain('button "Edit"')
  }, 60_000)

  it('shows captures past the trace node budget as cut', () => {
    // Each page is 45,000 nodes and distinct: 23 of them spend the budget of 1,000,000 nodes, so the 24th is cut.
    const page = (at: number) => [
      'HTML',
      {},
      [
        'BODY',
        {},
        ['H1', {}, `Page ${at}`],
        ...Array.from({ length: 44_995 }, () => ['DIV', {}])
      ]
    ]
    const events = Array.from({ length: 24 }, (_, at) =>
      action(`call@${at}`, `page@${at}`, at * 100, { html: page(at) })
    ).flat()
    const { text } = openTrace(events)
    expect(text('call@0')).toContain('heading[1] "Page 0"')
    expect(text('call@0')).not.toMatch(CUT_NOTE)
    expect(text('call@23')).toMatch(CUT_NOTE)
    expect(text('call@23')).not.toContain('Page 23')
  }, 60_000)
})
