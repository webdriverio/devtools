import { describe, expect, it, vi } from 'vitest'
import { traceActionDetail } from '../src/action-detail.js'
import { traceActions } from '../src/action-list.js'
import { orderedActions } from '../src/actions.js'
import { traceConsole } from '../src/console.js'
import { traceErrors } from '../src/errors.js'
import { traceNetwork } from '../src/network.js'
import { traceNetworkRequest } from '../src/network-request.js'
import type { TextContext } from '../src/returned-text.js'
import { traceScreenshot } from '../src/trace-screenshot.js'
import { traceSnapshot } from '../src/trace-snapshot.js'
import { traceStateOf } from '../src/open-trace.js'
import { traceSummary } from '../src/summary.js'
import { traceTranscript } from '../src/transcript.js'
import type { ScreenshotImage } from '../src/types.js'
import {
  openChromeTrace,
  openResourceTimingTrace
} from './console-network-traces.js'
import { openNativeTrace } from './page-state-traces.js'
import { allPages, fixtures, openFixture } from './traces.js'

// Redaction and untrusted-data marking hook in at returnedText, so every text a query returns must carry its mark.
vi.mock('../src/returned-text.js', async () => {
  const { clipText } = await import('../src/budget.js')
  const returnedText = (text: string, context: TextContext) =>
    `<<${clipText(text, context.maxChars)}>>`
  return {
    returnedText,
    matchedText: (_state: unknown, text: string) => text,
    returnedValue: (value: unknown, context: TextContext) => {
      const json = JSON.stringify(value) as string | undefined
      return json === undefined ? undefined : returnedText(json, context)
    }
  }
})

const MARK = /<<[\s\S]*>>/

/** Values this package writes itself: ids, its own vocabularies, cursors and notes. */
const OWN_FIELDS = [
  'id',
  'level',
  'statusKind',
  'type',
  'nextCursor',
  'note',
  'source',
  'requestId'
]

const OWN = new Set(OWN_FIELDS)

/** Every string a result holds, with its path, header names included, minus the fields this package writes itself; a list's items are named by the list's field. */
function returnedStrings(
  value: unknown,
  own: ReadonlySet<string>,
  path: string[] = []
): string[][] {
  const field =
    [...path].reverse().find((segment) => !/^\d+$/.test(segment)) ?? ''
  if (typeof value === 'string') {
    return own.has(field) ? [] : [[path.join('.'), value]]
  }
  const last = path[path.length - 1] ?? ''
  if (Array.isArray(value)) {
    return value.flatMap((item, at) =>
      returnedStrings(item, own, [...path, `${at}`])
    )
  }
  if (value && typeof value === 'object') {
    const isHeaderMap = /Headers$/.test(last)
    return Object.entries(value).flatMap(([key, item]) => [
      ...(isHeaderMap ? [[[...path, '(name)'].join('.'), key]] : []),
      ...returnedStrings(item, own, [...path, key])
    ])
  }
  return []
}

function unmarked(result: unknown, own: ReadonlySet<string> = OWN): string[][] {
  return returnedStrings(result, own).filter(([, text]) => !MARK.test(text!))
}

describe('returnedText', () => {
  it('marks every text of a console listing', async () => {
    const page = traceConsole(await openChromeTrace(), {
      levels: [],
      maxLineChars: 30
    })
    expect(page.items.some((line) => line.source)).toBe(true)
    expect(unmarked(page, OWN)).toEqual([])
  })

  it('marks every text of a request listing, the origin included', async () => {
    const page = traceNetwork(await openChromeTrace())
    expect(page.origin).toMatch(MARK)
    expect(unmarked(page)).toEqual([])
  })

  it('marks every text of a Resource Timing listing', async () => {
    expect(unmarked(traceNetwork(await openResourceTimingTrace()))).toEqual([])
  })

  it.each(['0', '1', '2', '3'])(
    'marks every text of request %s with its body, header names included',
    async (id) => {
      const detail = await traceNetworkRequest(await openChromeTrace(), id, {
        body: true
      })
      expect(returnedStrings(detail, OWN).length).toBeGreaterThan(0)
      expect(unmarked(detail)).toEqual([])
    }
  )

  // A capture's callId names the action; its title is the action's, returned through the same exit as the action queries' titles.
  const PAGE_STATE_OWN = new Set([...OWN_FIELDS, 'callId', 'mimeType'])

  it.each([
    ['a web page', 'selenium-mocha-2026-11-10-ee505b9c.zip', 'call@15'],
    ['a native app', 'native', 'call@2']
  ])(
    'marks every text of the accessibility tree of %s, header included',
    async (_kind, name, callId) => {
      const trace =
        name === 'native' ? await openNativeTrace() : await openFixture(name)
      const snapshot = traceSnapshot(trace, callId)
      expect(snapshot?.header).toMatch(MARK)
      expect(snapshot?.items.length).toBeGreaterThan(0)
      expect(unmarked(snapshot, PAGE_STATE_OWN)).toEqual([])
    }
  )

  it("marks the capture's title, the only text beside a screenshot's image", async () => {
    const shot = await traceScreenshot(await openNativeTrace(), 'call@2')
    const { bytes, ...fields } = shot as ScreenshotImage
    expect(bytes.byteLength).toBeGreaterThan(0)
    expect(returnedStrings(fields, PAGE_STATE_OWN)).toEqual([
      ['capture.title', expect.stringMatching(MARK)]
    ])
  })

  it('marks why a screenshot did not come back', async () => {
    const trace = await openNativeTrace()
    const { archive } = traceStateOf(trace)
    archive.sizeOf = () => undefined
    const shot = await traceScreenshot(trace, 'call@1')
    expect(shot).toHaveProperty('unavailable')
    expect(unmarked(shot, PAGE_STATE_OWN)).toEqual([])
  })

  // Ids, statuses and outcomes are this package's; `children` and `parent` of a detail name actions by callId.
  const ACTION_OWN = new Set([
    'callId',
    'requestId',
    'status',
    'outcome',
    'kind',
    'nextCursor',
    'parent',
    'children'
  ])

  describe.each(fixtures)('over $zipName', ({ zipName }) => {
    it('marks every text of the summary, errors, actions and transcript', async () => {
      const handle = await openFixture(zipName)
      const results = [
        traceSummary(handle),
        ...allPages((cursor) => traceErrors(handle, { cursor })),
        ...allPages((cursor) => traceActions(handle, { cursor })),
        ...(traceTranscript(handle)
          ? allPages((cursor) => traceTranscript(handle, { cursor })!)
          : [])
      ]
      expect(returnedStrings(results, ACTION_OWN).length).toBeGreaterThan(0)
      expect(unmarked(results, ACTION_OWN)).toEqual([])
    })

    it("marks every text of each action's detail, its source lines included", async () => {
      const handle = await openFixture(zipName)
      const details = orderedActions(traceStateOf(handle).data).map(
        ({ callId }) => traceActionDetail(handle, callId)
      )
      expect(details.some((detail) => detail.source)).toBe(true)
      expect(unmarked(details, ACTION_OWN)).toEqual([])
    })
  })
})
