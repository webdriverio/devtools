import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'

import { parseTraceZip } from '../src/trace-reader.js'
import { buildConsoleLogs } from '../src/trace-reader-utils.js'
import {
  isEagerEntry,
  storedEntry,
  storedSourceHash
} from '../src/trace-reader-entries.js'

const SPEC = '/project/tests/checkout.spec.ts'
const SPEC_SHA1 = createHash('sha1').update(SPEC).digest('hex')
const WALL = 1_700_000_000_000

const ndjson = (events: object[]) =>
  strToU8(events.map((event) => JSON.stringify(event)).join('\n'))

describe('storedEntry', () => {
  const names = new Set([
    'screencast/page@1-100.jpeg',
    'resources/abc',
    'resources/def.png'
  ])

  it('finds an entry named by its path, or by a resource name under resources/, with any suffix it is given', () => {
    expect(storedEntry(names, 'screencast/page@1-100.jpeg')).toBe(
      'screencast/page@1-100.jpeg'
    )
    expect(storedEntry(names, 'abc')).toBe('resources/abc')
    expect(storedEntry(names, 'def', ['', '.jpeg', '.png'])).toBe(
      'resources/def.png'
    )
    expect(storedEntry(names, 'def')).toBeUndefined()
    expect(storedEntry(names, undefined)).toBeUndefined()
  })
})

describe('storedSourceHash', () => {
  it('reads the path hash from either layout a source is stored in', () => {
    expect(storedSourceHash(`resources/src@${SPEC_SHA1}.txt`)).toBe(SPEC_SHA1)
    expect(storedSourceHash(`src/${SPEC_SHA1}.ts`)).toBe(SPEC_SHA1)
    expect(storedSourceHash(`src/${SPEC_SHA1}`)).toBe(SPEC_SHA1)
    expect(storedSourceHash(`resources/${SPEC_SHA1}.txt`)).toBeUndefined()
    expect(storedSourceHash(`attachments/${SPEC_SHA1}`)).toBeUndefined()
  })
})

describe('isEagerEntry over other layouts', () => {
  it('reads every top-level entry and a stored source up front, and frames and attachments in folders on demand', () => {
    expect(
      ['test.trace', '2-trace.network', `src/${SPEC_SHA1}.ts`].every(
        isEagerEntry
      )
    ).toBe(true)
    expect(
      ['screencast/page@1-100.jpeg', `attachments/${SPEC_SHA1}`].some(
        isEagerEntry
      )
    ).toBe(false)
  })
})

/** A zip in the layout of a writer that names frames and sources by path, keeps a call's target apart from its title, records page errors as events, and keeps a failure's detail on the runner step. */
function otherLayoutZip(): Uint8Array {
  const context = {
    type: 'context-options',
    wallTime: WALL,
    monotonicTime: 0,
    browserName: 'chromium',
    options: {}
  }
  const runner = [
    { ...context, browserName: '' },
    {
      type: 'before',
      callId: 'step@1',
      stepId: 'step@1',
      startTime: 10,
      class: 'Test',
      method: 'expect',
      title: 'Expect "toHaveCount"',
      subtitle: "getByRole('row')",
      stack: [{ file: SPEC, line: 7, column: 3 }]
    },
    {
      type: 'after',
      callId: 'step@1',
      endTime: 40,
      error: {
        message:
          'Error: \u001b[2mexpect(\u001b[22mlocator).toHaveCount\n\nExpected: \u001b[32m3\u001b[39m\nReceived: \u001b[31m2\u001b[39m'
      }
    }
  ]
  const browser = [
    context,
    {
      type: 'before',
      callId: 'call@2',
      stepId: 'step@1',
      startTime: 11,
      class: 'Frame',
      method: 'expect',
      params: { selector: 'internal:role=row' }
    },
    {
      type: 'after',
      callId: 'call@2',
      endTime: 39,
      error: { message: 'Expect failed' }
    },
    {
      type: 'screencast-frame',
      file: 'screencast/page@1-20.jpeg',
      timestamp: 20
    },
    {
      type: 'event',
      time: 30,
      class: 'BrowserContext',
      method: 'pageError',
      params: {
        error: {
          error: {
            name: 'TypeError',
            message: 'cart is undefined',
            stack: 'TypeError: cart is undefined\n    at checkout.js:4:2'
          }
        }
      }
    }
  ]
  const har = {
    type: 'resource-snapshot',
    snapshot: {
      startedDateTime: new Date(WALL + 25).toISOString(),
      time: -1,
      request: { method: 'GET', url: 'https://shop.test/api', headers: [] },
      response: {
        status: -1,
        statusText: 'net::ERR_NAME_NOT_RESOLVED',
        headers: [],
        content: { size: -1, mimeType: 'x-unknown' }
      }
    }
  }
  const page = {
    type: 'resource-snapshot',
    snapshot: {
      startedDateTime: new Date(WALL + 5).toISOString(),
      time: 12,
      request: { method: 'GET', url: 'https://shop.test/', headers: [] },
      response: {
        status: 200,
        statusText: 'OK',
        headers: [],
        content: {
          size: 13,
          mimeType: 'text/html',
          _file: 'resources/b0d1e5.html'
        }
      }
    }
  }
  return zipSync({
    'test.trace': ndjson(runner),
    '0-trace.trace': ndjson(browser),
    '0-trace.network': ndjson([page, har]),
    'resources/b0d1e5.html': strToU8('<p>cart</p>'),
    [`src/${SPEC_SHA1}.ts`]: strToU8('line\n'.repeat(10)),
    'screencast/page@1-20.jpeg': strToU8('frame'),
    'attachments/a1': strToU8('attachment')
  })
}

describe('parseTraceZip over another writer layout', () => {
  const data = parseTraceZip(otherLayoutZip())
  const [command] = data.trace.commands

  it('reads a frame named by its entry path', () => {
    expect(data.frames.map((frame) => frame.entry)).toEqual([
      'screencast/page@1-20.jpeg'
    ])
  })

  it('reads a source stored under src/ by the hash of its path', () => {
    expect(Object.keys(data.trace.sources)).toEqual([SPEC])
  })

  it("titles a call with its runner step and the step's target", () => {
    expect(data.trace.commands).toHaveLength(1)
    expect(command?.title).toBe('Expect "toHaveCount" getByRole(\'row\')')
  })

  it("takes the runner step's error over the call's bare one, without colour codes", () => {
    expect(command?.error?.message).toBe(
      'Error: expect(locator).toHaveCount\n\nExpected: 3\nReceived: 2'
    )
  })

  it('reads a page error event as a browser console error', () => {
    expect(data.trace.consoleLogs).toEqual([
      {
        type: 'error',
        args: ['TypeError: cart is undefined\n    at checkout.js:4:2'],
        timestamp: WALL + 30,
        source: 'browser'
      }
    ])
  })

  it("reads HAR's -1 as a transport failure that ended, with no duration or size", () => {
    const request = data.trace.networkRequests[1]
    expect(request).toMatchObject({
      status: 0,
      statusText: 'net::ERR_NAME_NOT_RESOLVED',
      endTime: WALL + 25
    })
    expect(request).not.toHaveProperty('time')
    expect(request).not.toHaveProperty('size')
  })

  it('names a body stored by its entry path', () => {
    expect(data.responseBodies).toEqual({ '0': 'resources/b0d1e5.html' })
  })
})

describe('a runner step that wraps several browser calls', () => {
  it('leaves each call its own title and error, and fails a call without one with the step', () => {
    const context = {
      type: 'context-options',
      wallTime: WALL,
      monotonicTime: 0,
      browserName: 'chromium'
    }
    const { trace } = parseTraceZip(
      zipSync({
        'test.trace': ndjson([
          context,
          {
            type: 'before',
            callId: 'step@1',
            stepId: 'step@1',
            startTime: 1,
            class: 'Test',
            method: 'expect',
            title: 'Expect "toPass"'
          },
          {
            type: 'after',
            callId: 'step@1',
            endTime: 30,
            error: { message: 'step failed' }
          }
        ]),
        '0-trace.trace': ndjson([
          context,
          {
            type: 'before',
            callId: 'call@2',
            stepId: 'step@1',
            startTime: 2,
            class: 'Frame',
            method: 'click',
            title: 'Click once',
            params: { selector: '#a' }
          },
          {
            type: 'after',
            callId: 'call@2',
            endTime: 10,
            error: { message: 'first attempt timed out' }
          },
          {
            type: 'before',
            callId: 'call@3',
            stepId: 'step@1',
            startTime: 11,
            class: 'Frame',
            method: 'click',
            title: 'Click again',
            params: { selector: '#a' }
          },
          { type: 'after', callId: 'call@3', endTime: 20 }
        ])
      })
    )
    expect(
      trace.commands.map((command) => [command.title, command.error?.message])
    ).toEqual([
      ['Click once', 'first attempt timed out'],
      ['Click again', 'step failed']
    ])
  })
})

describe('a console line whose text only the event carries', () => {
  it('reads the text when the event lists no arguments, as for a message the browser wrote itself', () => {
    expect(
      buildConsoleLogs([
        {
          type: 'console',
          messageType: 'error',
          text: 'Failed to load resource: net::ERR_NAME_NOT_RESOLVED',
          args: [],
          time: 10
        },
        {
          type: 'console',
          messageType: 'log',
          text: 'hi',
          args: [{ preview: 'hi', value: 'hi' }],
          time: 20
        }
      ]).map((log) => log.args)
    ).toEqual([['Failed to load resource: net::ERR_NAME_NOT_RESOLVED'], ['hi']])
  })
})
