// A credential the trace recorded in a request header is masked wherever else it shows: a title built from an assertion's values, a result, an error, the console, a URL.

import { describe, expect, it } from 'vitest'
import type { NetworkRequest } from '@wdio/devtools-shared'
import { traceActionDetail } from '../src/action-detail.js'
import { traceActions } from '../src/action-list.js'
import { traceConsole } from '../src/console.js'
import { traceErrors } from '../src/errors.js'
import { traceNetwork } from '../src/network.js'
import { MAX_RECORDED_CREDENTIALS } from '../src/constants.js'
import { recordedCredentials } from '../src/recorded-credentials.js'
import { traceTranscript } from '../src/transcript.js'
import type { TraceHandle } from '../src/types.js'
import { openWritten } from './traces.js'

const START = 1_700_000_000_000
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.recorded.signature'
const SESSION_ID = '9f8e7d6c5b4a3210'
const SHORT = 'abc'
const ROOMY = { maxChars: 50_000 }

function openTrace(
  options: Parameters<typeof openWritten>[1] = {}
): Promise<TraceHandle> {
  return openWritten(
    {
      commands: [
        {
          command: 'assert.equal',
          args: [`Bearer ${TOKEN}`, `Bearer ${TOKEN}x`],
          result: { authorization: `Bearer ${TOKEN}` },
          error: {
            name: 'AssertionError',
            message: `expected "Bearer ${TOKEN}" to be "Bearer ${TOKEN}x"`
          },
          startTime: START + 100,
          timestamp: START + 200
        },
        {
          command: 'url',
          args: [`https://site.test/home?sid=${SESSION_ID}`],
          startTime: START + 300,
          timestamp: START + 350
        },
        {
          command: 'assert.equal',
          args: [`session cookie value is: ${SESSION_ID}`, 'cookie'],
          startTime: START + 360,
          timestamp: START + 380
        }
      ],
      consoleLogs: [
        {
          type: 'error',
          args: [`session ${SESSION_ID} expired, token ${TOKEN}`],
          timestamp: START + 250,
          source: 'browser'
        }
      ],
      networkRequests: [
        {
          id: 'api',
          url: 'https://site.test/api/me',
          method: 'GET',
          type: 'fetch',
          startTime: START + 110,
          timestamp: START + 110,
          endTime: START + 150,
          status: 401,
          requestHeaders: {
            Authorization: `Bearer ${TOKEN}`,
            Cookie: `theme=dark; session=${SESSION_ID}; x=${SHORT}`
          },
          responseHeaders: { 'set-cookie': `session=${SESSION_ID}; HttpOnly` }
        }
      ],
      startTime: START
    },
    options
  )
}

function everyText(handle: TraceHandle): string {
  const actions = traceActions(handle, ROOMY)
  return JSON.stringify([
    actions,
    ...actions.items.map((row) => traceActionDetail(handle, row.callId, ROOMY)),
    traceErrors(handle, ROOMY),
    traceConsole(handle, { ...ROOMY, levels: [] }),
    traceNetwork(handle, ROOMY),
    traceTranscript(handle, ROOMY)
  ])
}

describe('credentials a trace recorded in request headers', () => {
  it('are masked in every other text a query returns', async () => {
    const text = everyText(await openTrace())
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain(SESSION_ID)
    expect(text).toContain('••••')
  })

  it('are masked in the start an assertion title keeps of a long value', async () => {
    const text = everyText(await openTrace())
    expect(text).not.toContain(TOKEN.slice(0, 30))
  })

  it('are masked where an assertion title cut a value that held one after other text', async () => {
    const text = everyText(await openTrace())
    expect(text).toContain('session cookie value is: ••••…')
    expect(text).not.toContain(SESSION_ID.slice(0, 8))
  })

  it('leave the rest of a text that held one as it was', async () => {
    const text = everyText(await openTrace())
    expect(text).toContain('assert.equal(')
    expect(text).toContain('expired, token')
  })

  it('are masked alongside what a caller pattern names', async () => {
    const text = everyText(
      await openTrace({ redactPatterns: { text: ['expired'] } })
    )
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain(SESSION_ID)
    expect(text).not.toContain('expired')
    expect(text).toContain('session cookie value is: ••••…')
  })

  it('come back as recorded with redaction off', async () => {
    const text = everyText(await openTrace({ redact: false }))
    expect(text).toContain(TOKEN)
    expect(text).toContain(SESSION_ID)
  })
})

describe('a trace whose responses rotate a cookie', () => {
  const rotating = (index: number) =>
    `rotating-${index}-`.padEnd(112, 'session')
  const last = rotating(MAX_RECORDED_CREDENTIALS - 1)

  it(`opens and answers queries quickly with ${MAX_RECORDED_CREDENTIALS} different values`, async () => {
    const started = performance.now()
    const handle = await openWritten({
      commands: [
        {
          command: 'url',
          args: ['https://site.test/home'],
          startTime: START + 1,
          timestamp: START + 2
        }
      ],
      consoleLogs: Array.from({ length: 200 }, (_, index) => ({
        type: 'log' as const,
        args: [`console line ${index} `.repeat(40), `cookie ${last}`],
        timestamp: START + 3,
        source: 'browser' as const
      })),
      networkRequests: Array.from(
        { length: MAX_RECORDED_CREDENTIALS },
        (_, index) => ({
          id: `asset-${index}`,
          url: `https://site.test/asset-${index}.js`,
          method: 'GET',
          type: 'script',
          startTime: START + 3,
          timestamp: START + 3,
          endTime: START + 4,
          status: 200,
          responseHeaders: {
            'set-cookie': `balancer=${rotating(index)}`
          }
        })
      ),
      startTime: START
    })
    const text = everyText(handle)
    expect(text).toContain('console line 0 ')
    expect(text).not.toContain(last)
    expect(performance.now() - started).toBeLessThan(10_000)
  }, 60_000)
})

describe('recordedCredentials', () => {
  const requested = (headers: Record<string, string>) =>
    recordedCredentials([{ requestHeaders: headers } as NetworkRequest])

  it('takes a Basic password of letters alone, which a cookie of letters is not', () => {
    const basic = btoa('admin:SuperSecretPassword')
    expect(requested({ Authorization: `Basic ${basic}` })).toContain(
      'SuperSecretPassword'
    )
    expect(requested({ Cookie: 'consent=accepted' })).toEqual([])
  })
})
