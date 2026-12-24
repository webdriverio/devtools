import { describe, expect, it } from 'vitest'
import type {
  CommandLog,
  TestMetadataEntry,
  TestMetadataMap
} from '@wdio/devtools-shared'
import { actionResolver, LOOKUP_ACTION } from '../src/ending-lookups.js'
import { exportTraceZip } from '../src/trace-exporter.js'
import { parseTraceZip } from '../src/trace-reader.js'

const MISSING = 'no such element: Unable to locate element: #user'

const row = (
  command: string,
  at: number,
  extra: Partial<CommandLog> = {}
): CommandLog => ({
  command,
  args: [],
  startTime: at,
  timestamp: at + 5,
  testUid: 't1',
  ...extra
})
const lookup = (at: number, extra: Partial<CommandLog> = {}) =>
  row('findElement', at, {
    selector: '#user',
    error: { name: 'NoSuchElementError', message: `${MISSING}\n  (Session)` },
    ...extra
  })
const test = (extra: Partial<TestMetadataEntry>): TestMetadataMap =>
  new Map([['t1', { title: 'logs in', specFile: '/a.js', ...extra }]])

describe('actionResolver', () => {
  it('keeps the lookup the test failure quotes, whatever a hook did after it', () => {
    const rows = [row('get', 1), lookup(10), row('click', 20)]
    const actionOf = actionResolver(
      rows,
      test({ state: 'failed', error: `NoSuchElementError: ${MISSING}` })
    )
    expect(actionOf(rows[1])).toBe(LOOKUP_ACTION)
  })

  it('keeps a `$` refused for matching several elements', () => {
    const message = 'strict mode violation: `$("li")` resolved to 2 elements'
    const rows = [
      row('url', 1),
      row('$', 10, { args: ['li'], error: { name: 'Error', message } })
    ]
    const actionOf = actionResolver(
      rows,
      test({ state: 'failed', error: `${message}, expected 1.` })
    )
    expect(actionOf(rows[1])).toBe(LOOKUP_ACTION)
  })

  it('without a message, keeps a lookup only when it was the last thing the test did', () => {
    const failed = test({ state: 'failed' })
    const last = [row('get', 1), lookup(10), row('takeScreenshot', 20)]
    expect(actionResolver(last, failed)(last[1])).toBe(LOOKUP_ACTION)

    const caught = [lookup(10), row('findElement', 20), row('getText', 30)]
    expect(actionResolver(caught, failed)(caught[0])).toBeNull()
  })

  it('leaves out a lookup the test expected to fail, and a poll of a wait', () => {
    const rows = [row('get', 1), lookup(10)]
    expect(actionResolver(rows, test({ state: 'passed' }))(rows[1])).toBeNull()

    const polled = [lookup(10, { parentId: 1 })]
    expect(
      actionResolver(polled, test({ state: 'failed' }))(polled[0])
    ).toBeNull()
  })

  it('reads back from a zip as the failed findElement it was', async () => {
    const zip = await exportTraceZip(
      {
        commands: [row('get', 1000, { args: ['http://a.test'] }), lookup(1010)],
        consoleLogs: [],
        networkRequests: [],
        mutations: [],
        logs: [],
        sources: {},
        metadata: { type: 'testrunner' }
      } as unknown as Parameters<typeof exportTraceZip>[0],
      { testMetadata: test({ state: 'failed' }) }
    )
    const { commands } = parseTraceZip(zip).trace
    expect(commands).toHaveLength(2)
    expect(commands[1]).toMatchObject({
      command: 'findElement',
      selector: '#user',
      error: { message: expect.stringContaining(MISSING) }
    })
  })
})
