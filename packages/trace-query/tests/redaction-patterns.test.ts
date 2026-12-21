// Acceptance for user redaction patterns: every query masks the named headers, query parameters, body fields and texts, on top of the defaults.

import { REDACTED_SECRET } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'
import { traceActionDetail } from '../src/action-detail.js'
import { traceConsole } from '../src/console.js'
import { traceNetwork } from '../src/network.js'
import { traceNetworkRequest } from '../src/network-request.js'
import { bytesZipSource } from '@wdio/devtools-trace/trace-reader'
import { openTrace, openTraceSource, traceStateOf } from '../src/open-trace.js'
import { traceRedactor } from '../src/redaction.js'
import { traceSnapshot } from '../src/trace-snapshot.js'
import { traceTranscript } from '../src/transcript.js'
import type { RedactPatterns, TraceHandle } from '../src/types.js'
import { everyResult, leaked } from './every-result.js'
import { capture } from './page-state-traces.js'
import { fixtureBytes, fixtures, openWritten } from './traces.js'

const START = 1_700_000_000_000
const ORIGIN = 'http://127.0.0.1:4567'
const PASSWORD = 'hunter2-Correct'
const BEARER = 'eyJhbGciOiJIUzI1NiJ9.payload.signature'
const API_KEY = 'header-fixture-value'
const ACCESS_TOKEN = 'query-fixture-value'
const NESTED_TOKEN = 'qp-nested-8a7b6c'
const FIELD_SECRET = 'field-fixture-value'
const LIST_SECRET = 'fld-list-1f2e3d'
const ACCOUNT = 'acct 4417/Zq9'

const PATTERNS: RedactPatterns = {
  headers: ['X-Api-Key'],
  queryParams: ['access_token'],
  bodyFields: ['apiSecret'],
  text: [ACCOUNT]
}

const SIGNED_URL = `${ORIGIN}/api/items?access_token=${ACCESS_TOKEN}&page=2`
const CALLBACK_URL = `${ORIGIN}/login?next=${encodeURIComponent(`/cb?access_token=${NESTED_TOKEN}&x=1`)}`

function openPatternTrace(options: PatternOptions = {}): Promise<TraceHandle> {
  return openWritten(
    {
      commands: [
        {
          command: 'url',
          args: [SIGNED_URL],
          startTime: START + 100,
          timestamp: START + 150
        },
        {
          command: 'setValue',
          selector: '#password',
          args: ['#password', PASSWORD],
          startTime: START + 200,
          timestamp: START + 250
        },
        {
          command: 'execute',
          title: `execute("lookup ${ACCOUNT}")`,
          args: [
            { apiSecret: FIELD_SECRET, deep: { APISECRET: [LIST_SECRET] } }
          ],
          result: {
            headers: { 'x-api-key': API_KEY },
            raw: JSON.stringify({ apiSecret: FIELD_SECRET }),
            account: ACCOUNT
          },
          startTime: START + 300,
          timestamp: START + 350
        },
        {
          command: 'url',
          args: [CALLBACK_URL],
          error: {
            name: 'Error',
            message: `navigation to ${SIGNED_URL} failed for ${ACCOUNT}`
          },
          startTime: START + 400,
          timestamp: START + 450
        }
      ],
      consoleLogs: [
        {
          type: 'error',
          args: [
            `GET ${SIGNED_URL} failed: {"apiSecret": "${FIELD_SECRET}"} for ${encodeURIComponent(ACCOUNT)}`
          ],
          timestamp: START + 320,
          source: 'browser'
        }
      ],
      networkRequests: [
        {
          id: 'items',
          url: SIGNED_URL,
          method: 'GET',
          type: 'fetch',
          startTime: START + 310,
          timestamp: START + 310,
          endTime: START + 340,
          status: 500,
          statusText: 'Internal Server Error',
          requestHeaders: {
            Authorization: `Bearer ${BEARER}`,
            'X-API-KEY': API_KEY,
            accept: 'application/json'
          },
          responseBody: JSON.stringify({
            user: {
              name: 'ann',
              apiSecret: FIELD_SECRET,
              apiSecretList: 'kept'
            },
            again: [{ apisecret: [LIST_SECRET, 7] }],
            note: ACCOUNT
          }),
          response: {
            fromCache: false,
            headers: {},
            mimeType: 'application/json',
            status: 500
          }
        },
        {
          id: 'form',
          url: CALLBACK_URL,
          method: 'POST',
          type: 'fetch',
          startTime: START + 410,
          timestamp: START + 410,
          endTime: START + 420,
          status: 200,
          responseBody: `apiSecret=${FIELD_SECRET}&name=ann&access_token=${ACCESS_TOKEN}`,
          response: {
            fromCache: false,
            headers: {},
            mimeType: 'text/plain',
            status: 200
          }
        }
      ],
      actionSnapshots: [
        capture(
          START + 350,
          [
            `[Page: Items, ${SIGNED_URL}]`,
            `    link "${ACCOUNT}"  →  a.account`
          ].join('\n')
        )
      ],
      startTime: START
    },
    options
  )
}

const PATTERN_SECRETS = [
  API_KEY,
  ACCESS_TOKEN,
  NESTED_TOKEN,
  FIELD_SECRET,
  LIST_SECRET,
  ACCOUNT,
  encodeURIComponent(ACCOUNT)
]
const DEFAULT_SECRETS = [PASSWORD, BEARER]

type PatternOptions = { redact?: boolean; redactPatterns?: RedactPatterns }

/** Every result for the pattern trace, a copy parted at each action included, both read with `options`. */
const results = async (options: PatternOptions = {}) =>
  everyResult(await openPatternTrace(options), ACCOUNT, (commands) =>
    openWritten({ commands, startTime: START }, options)
  )

describe('redaction patterns', () => {
  it('leaves every named value in place without patterns, so the trace exercises each one', async () => {
    const unpatterned = await results()
    expect(leaked(unpatterned, PATTERN_SECRETS)).toEqual(PATTERN_SECRETS)
    expect(leaked(unpatterned, DEFAULT_SECRETS)).toEqual([])
  })

  it('returns none of the named values, nor the defaults, from any query', async () => {
    const masked = await results({ redactPatterns: PATTERNS })
    expect(leaked(masked, [...PATTERN_SECRETS, ...DEFAULT_SECRETS])).toEqual([])
    expect(JSON.stringify(masked)).toContain('page=2')
  })

  it('turns everything off with redact: false, patterns included', async () => {
    const raw = await results({ redact: false, redactPatterns: PATTERNS })
    expect(leaked(raw, [...PATTERN_SECRETS, ...DEFAULT_SECRETS])).toEqual([
      ...PATTERN_SECRETS,
      ...DEFAULT_SECRETS
    ])
  })

  it('masks a named header by name, in any case, beside the credential headers', async () => {
    const handle = await openPatternTrace({ redactPatterns: PATTERNS })
    expect((await traceNetworkRequest(handle, '0')).requestHeaders).toEqual({
      Authorization: REDACTED_SECRET,
      'X-API-KEY': REDACTED_SECRET,
      accept: 'application/json'
    })
  })

  it('masks a query parameter in a URL and keeps the others', async () => {
    const handle = await openPatternTrace({ redactPatterns: PATTERNS })
    const row = traceNetwork(handle).items[0]!
    expect(row.url).toBe(`/api/items?access_token=${REDACTED_SECRET}&page=2`)
  })

  it('masks body fields at any depth in JSON and form bodies, keeping other keys', async () => {
    const handle = await openPatternTrace({ redactPatterns: PATTERNS })
    const json = await traceNetworkRequest(handle, '0', { body: true })
    expect(JSON.parse(json.body!)).toEqual({
      user: { name: 'ann', apiSecret: REDACTED_SECRET, apiSecretList: 'kept' },
      again: [{ apisecret: REDACTED_SECRET }],
      note: REDACTED_SECRET
    })
    const form = await traceNetworkRequest(handle, '1', { body: true })
    expect(form.body).toBe(
      `apiSecret=${REDACTED_SECRET}&name=ann&access_token=${REDACTED_SECRET}`
    )
  })

  it('masks fields, headers and texts inside the arguments and result of an action', async () => {
    const handle = await openPatternTrace({ redactPatterns: PATTERNS })
    const detail = traceActionDetail(handle, 'call@3')
    expect(JSON.parse(detail.args!)).toEqual([
      { apiSecret: REDACTED_SECRET, deep: { APISECRET: REDACTED_SECRET } }
    ])
    expect(JSON.parse(detail.result!)).toEqual({
      headers: { 'x-api-key': REDACTED_SECRET },
      raw: `{"apiSecret":"${REDACTED_SECRET}"}`,
      account: REDACTED_SECRET
    })
  })

  it('matches filters against the masked text', async () => {
    const handle = await openPatternTrace({ redactPatterns: PATTERNS })
    for (const secret of [ACCESS_TOKEN, FIELD_SECRET, 'acct%204417']) {
      expect(traceConsole(handle, { text: secret }).total).toBe(0)
    }
    expect(traceConsole(handle, { text: 'apiSecret' }).total).toBe(1)
    expect(traceNetwork(handle, { url: ACCESS_TOKEN }).total).toBe(0)
    expect(traceNetwork(handle, { url: NESTED_TOKEN }).total).toBe(0)
    expect(traceNetwork(handle, { url: 'page=2' }).total).toBe(1)
    expect(
      traceSnapshot(handle, 'call@3', { locator: 'a.account' })?.items
    ).toEqual([`link "${REDACTED_SECRET}"  →  a.account`])
  })
})

describe('redaction patterns beside typed passwords', () => {
  const typing = (password: string) => ({
    commands: [
      {
        command: 'setValue',
        selector: '#password',
        args: ['#password', password],
        timestamp: START
      }
    ],
    mutations: []
  })

  it('masks a field whose name holds a typed password', () => {
    const redactor = traceRedactor(typing('secret'), {
      bodyFields: ['client_secret']
    })
    for (const text of [
      '{"client_secret":"hidden-value"}',
      'client_secret=hidden-value&x=1'
    ]) {
      expect(redactor.text(text)).not.toContain('hidden-value')
    }
  })

  it('still masks a typed password that runs past a field value', () => {
    const redactor = traceRedactor(typing('correct horse battery staple'), {
      queryParams: ['apiSecret'],
      text: ['battery staple and more']
    })
    expect(
      redactor.text('login apiSecret=correct horse battery staple and more')
    ).toBe(`login apiSecret=${REDACTED_SECRET}`)
  })
})

describe('redaction patterns over text read a line at a time', () => {
  const VALUE = { apiSecret: ['hidden-value'] }
  const SOURCE = [
    "it('posts', async () => {",
    `  const body = ${JSON.stringify(VALUE, null, 2).replace(/\n/g, '\n  ')}`,
    '  await browser.url(body)',
    '})'
  ].join('\n')

  const openMultiline = () =>
    openWritten(
      {
        sources: { '/spec.ts': SOURCE },
        commands: [
          {
            command: 'url',
            args: ['/post'],
            callSource: '/spec.ts:7:9',
            error: {
              name: 'Error',
              message: `rejected ${JSON.stringify(VALUE, null, 2)}`
            },
            startTime: START + 100,
            timestamp: START + 150
          }
        ],
        startTime: START
      },
      { redactPatterns: { bodyFields: ['apiSecret'] } }
    )

  it('masks a value running onto later lines of the test source, keeping each line its number', async () => {
    const { source } = traceActionDetail(await openMultiline(), 'call@1', {
      contextLines: 5
    })
    expect(source?.join('\n')).not.toContain('hidden-value')
    expect(source).toContain('>7 |   await browser.url(body)')
  })

  it('masks a value running onto later lines of the transcript', async () => {
    const transcript = traceTranscript(await openMultiline())
    expect(transcript?.items.join('\n')).toContain('apiSecret')
    expect(transcript?.items.join('\n')).not.toContain('hidden-value')
  })
})

describe('invalid redaction patterns', () => {
  const refused: [string, unknown, RegExp][] = [
    ['a list', [], /redactPatterns must be an object/],
    ['an unknown field', { header: ['x-a'] }, /unknown field "header"/],
    [
      'a name with spaces around it',
      { headers: [' X-Api-Key'] },
      /headers\[0\] has spaces around it/
    ],
    [
      'a field that is not a list',
      { headers: 'x-a' },
      /redactPatterns\.headers must be a list/
    ],
    [
      'an entry that is not a string',
      { queryParams: [7] },
      /redactPatterns\.queryParams\[0\] must be a non-empty string/
    ],
    [
      'a blank name',
      { bodyFields: [' '] },
      /redactPatterns\.bodyFields\[0\] must be a non-empty string/
    ],
    [
      'a short text',
      { text: ['abc'] },
      /redactPatterns\.text\[0\] is shorter than 4 characters/
    ],
    [
      'too many entries',
      { headers: Array.from({ length: 101 }, (_, i) => `h${i}`) },
      /at most 100/
    ],
    [
      'an entry that is too long',
      { text: ['x'.repeat(257)] },
      /at most 256 characters/
    ]
  ]

  it.each(refused)(
    'refuses %s when the trace is opened',
    async (_, patterns, message) => {
      await expect(
        openPatternTrace({ redactPatterns: patterns as RedactPatterns })
      ).rejects.toThrow(message)
    }
  )

  it('uses the patterns as they were checked, whatever the caller changes later', async () => {
    const text = ['acct 4417/Zq9']
    const opening = openTraceSource(
      bytesZipSource(fixtureBytes(fixtures[0]!.zipName)),
      { redactPatterns: { text } }
    )
    text[0] = 'a'
    const { redactor } = traceStateOf(await opening)
    expect(redactor!.text('a acct 4417/Zq9')).toBe(`a ${REDACTED_SECRET}`)
  })

  it('refuses them before reading anything, even with redaction off', async () => {
    await expect(
      openTrace('/no/such/trace.zip', {
        redact: false,
        redactPatterns: { text: ['abc'] }
      })
    ).rejects.toThrow(/redactPatterns\.text\[0\]/)
  })
})
