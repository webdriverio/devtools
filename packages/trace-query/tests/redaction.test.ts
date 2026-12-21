// Acceptance for default redaction: every query over a trace that typed a password and sent credentials returns neither.

import { REDACTED_SECRET, type TraceMutation } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'
import { traceActionDetail } from '../src/action-detail.js'
import { actionTree, traceActions } from '../src/action-list.js'
import { traceBlankScreens } from '../src/blank-screens.js'
import { orderedActions } from '../src/actions.js'
import { traceCompare } from '../src/compare.js'
import { traceConsole } from '../src/console.js'
import { traceErrors } from '../src/errors.js'
import { traceNetwork } from '../src/network.js'
import { traceNetworkRequest } from '../src/network-request.js'
import { traceStateOf } from '../src/open-trace.js'
import { traceSummary } from '../src/summary.js'
import { traceSnapshot } from '../src/trace-snapshot.js'
import { traceSource } from '../src/trace-source.js'
import { traceTimeline } from '../src/timeline.js'
import { traceTranscript } from '../src/transcript.js'
import type { TraceComparison, TraceHandle } from '../src/types.js'
import { capture } from './page-state-traces.js'
import { allPages, fixtures, openFixture, openWritten } from './traces.js'

const START = 1_700_000_000_000
const ORIGIN = 'http://127.0.0.1:4567'
/** The selector names nothing a password field would be called, so only the recorded DOM shows what the field was. */
const FIELD = '#login-key'
const PASSWORD = 'hunter2-Correct'
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.payload.signature'
const SESSION = 'session=9f8e7d6c5b4a3210'

const LOGIN_PAGE: TraceMutation = {
  type: 'childList',
  addedNodes: [
    {
      type: 'html',
      props: {
        children: [
          { type: 'input', props: { type: 'text', id: 'username' } },
          { type: 'input', props: { type: 'password', id: 'login-key' } }
        ]
      }
    }
  ],
  removedNodes: [],
  timestamp: START + 50
}

const SPEC = [
  "it('logs in', async () => {",
  "  await $('#username').setValue('tomsmith')",
  `  await $('${FIELD}').setValue('${PASSWORD}')`,
  "  await expect($('h2')).toHaveText('Secure Area')",
  '})'
].join('\n')

function openLoginTrace(redact?: boolean): Promise<TraceHandle> {
  return openWritten(
    {
      mutations: [LOGIN_PAGE],
      sources: { '/spec.ts': SPEC },
      commands: [
        {
          command: 'setValue',
          selector: '#username',
          title: 'Element.fill("#username")',
          args: ['#username', 'tomsmith'],
          callSource: '/spec.ts:2:24',
          startTime: START + 100,
          timestamp: START + 200
        },
        {
          command: 'setValue',
          selector: FIELD,
          title: `Element.fill("${FIELD}", "${PASSWORD}")`,
          args: [FIELD, PASSWORD],
          callSource: '/spec.ts:3:24',
          startTime: START + 300,
          timestamp: START + 400
        },
        {
          command: 'getValue',
          selector: FIELD,
          args: [],
          result: PASSWORD,
          startTime: START + 500,
          timestamp: START + 600
        },
        {
          command: 'toHaveText',
          selector: 'h2',
          args: ['Secure Area'],
          error: {
            name: 'AssertionError',
            message: `Expected "Secure Area", received "Wrong password ${PASSWORD}"`
          },
          callSource: '/spec.ts:4:22',
          startTime: START + 700,
          timestamp: START + 800
        }
      ],
      consoleLogs: [
        {
          type: 'error',
          args: [`login rejected for ${PASSWORD}`],
          timestamp: START + 650,
          source: 'browser'
        }
      ],
      networkRequests: [
        {
          id: 'login',
          url: `${ORIGIN}/api/login`,
          method: 'POST',
          type: 'fetch',
          startTime: START + 410,
          timestamp: START + 410,
          endTime: START + 450,
          status: 401,
          statusText: 'Unauthorized',
          requestHeaders: {
            Authorization: `Bearer ${TOKEN}`,
            Cookie: SESSION,
            accept: 'application/json'
          },
          responseHeaders: { 'Set-Cookie': `${SESSION}; HttpOnly` },
          responseBody: JSON.stringify({ rejected: PASSWORD }),
          response: {
            fromCache: false,
            headers: { 'Set-Cookie': `${SESSION}; HttpOnly` },
            mimeType: 'application/json',
            status: 401
          }
        }
      ],
      actionSnapshots: [
        capture(
          START + 400,
          [
            '[Page: Login, http://127.0.0.1:4567/login]',
            `    textbox "${PASSWORD}"  →  ${FIELD}`
          ].join('\n')
        )
      ],
      startTime: START
    },
    redact === undefined ? {} : { redact }
  )
}

const ROOMY = { maxChars: 50_000 }

/** The trace compared with copies of its rows that end before each top-level action, so the two part at that action wherever the rewritten rows still line up. */
async function partedAtEachAction(
  handle: TraceHandle
): Promise<TraceComparison[]> {
  const { commands } = traceStateOf(handle).data.trace
  const tops = actionTree(traceStateOf(handle).data).map((node) =>
    commands.indexOf(node.action.command)
  )
  return Promise.all(
    tops.map(async (at) =>
      traceCompare(
        handle,
        await openWritten({
          commands: commands.slice(0, at),
          startTime: START
        }),
        ROOMY
      )
    )
  )
}

/** Every result every query returns for the trace: each page of each listing, each action's detail and capture, and each request with its body. */
async function everyResult(handle: TraceHandle): Promise<unknown[]> {
  const { data } = traceStateOf(handle)
  const callIds = orderedActions(data).map((action) => action.callId)
  const network = allPages((cursor) =>
    traceNetwork(handle, { ...ROOMY, cursor })
  )
  const requestIds = network.flatMap((page) => page.items.map((row) => row.id))
  return [
    traceSummary(handle, ROOMY),
    ...(await partedAtEachAction(handle)),
    ...allPages((cursor) => traceErrors(handle, { ...ROOMY, cursor })),
    ...allPages((cursor) => traceActions(handle, { ...ROOMY, cursor })),
    ...callIds.map((callId) => traceActionDetail(handle, callId, ROOMY)),
    ...callIds.map((callId) => traceSnapshot(handle, callId, ROOMY)),
    ...(traceTranscript(handle, ROOMY)
      ? allPages((cursor) => traceTranscript(handle, { ...ROOMY, cursor })!)
      : []),
    ...allPages((cursor) =>
      traceConsole(handle, { ...ROOMY, levels: [], cursor })
    ),
    ...network,
    ...allPages((cursor) => traceTimeline(handle, { ...ROOMY, cursor })),
    ...Object.keys(data.trace.sources).map((file) =>
      traceSource(handle, { file, line: 1, contextLines: 50, ...ROOMY })
    ),
    ...(await Promise.all(
      requestIds.map((id) =>
        traceNetworkRequest(handle, id, { ...ROOMY, body: true })
      )
    )),
    // A decoder's error can echo what it read, such as an entry name holding a recorded value.
    await traceBlankScreens(handle, async () => {
      throw new Error(`cannot decode resources/${PASSWORD}.png`)
    })
  ]
}

/** A password as Python records it, one character per element. */
function characterList(password: string): string {
  return JSON.stringify([...password]).slice(1, -1)
}

/** Each secret every result holds, in the forms a result can carry it: as typed, JSON-escaped, and one character per element. */
function leaked(results: unknown[], secrets: readonly string[]): string[] {
  const text = JSON.stringify(results)
  return secrets.filter((secret) =>
    [
      secret,
      JSON.stringify(secret).slice(1, -1),
      characterList(secret),
      JSON.stringify(characterList(secret)).slice(1, -1)
    ].some((form) => text.includes(form))
  )
}

const SECRETS = [PASSWORD, TOKEN, '9f8e7d6c5b4a3210']

describe('default redaction', () => {
  it('returns every secret when redaction is off, so the trace exercises each one', async () => {
    const results = await everyResult(await openLoginTrace(false))
    expect(leaked(results, SECRETS)).toEqual(SECRETS)
  })

  it('sweeps comparisons that part at each action, so their text is checked too', async () => {
    const parted = await partedAtEachAction(await openLoginTrace(false))
    expect(parted.map((result) => result.divergence?.a.action?.callId)).toEqual(
      ['call@1', 'call@2', 'call@3']
    )
    expect(leaked(parted, [PASSWORD])).toEqual([PASSWORD])
  })

  it('returns no typed password, token or cookie from any query', async () => {
    const results = await everyResult(await openLoginTrace())
    expect(leaked(results, SECRETS)).toEqual([])
  })

  it('keeps what was typed into a field that is not a password', async () => {
    const handle = await openLoginTrace()
    const detail = traceActionDetail(handle, 'call@1')
    expect(detail.args).toBe('["#username","tomsmith"]')
    expect(detail.source?.join('\n')).toContain("setValue('tomsmith')")
  })

  it('masks a password where it was typed, read back and shown on the page', async () => {
    const handle = await openLoginTrace()
    expect(traceActionDetail(handle, 'call@2').args).toBe(
      `["${FIELD}","${REDACTED_SECRET}"]`
    )
    expect(traceActionDetail(handle, 'call@3').result).toBe(
      `"${REDACTED_SECRET}"`
    )
    expect(traceSnapshot(handle, 'call@2')?.items).toContain(
      `textbox "${REDACTED_SECRET}"  →  ${FIELD}`
    )
  })

  it('masks credential headers by name and leaves the others, bodies only when asked', async () => {
    const handle = await openLoginTrace()
    const detail = await traceNetworkRequest(handle, '0')
    expect(detail.requestHeaders).toEqual({
      Authorization: REDACTED_SECRET,
      Cookie: REDACTED_SECRET,
      accept: 'application/json'
    })
    expect(detail.responseHeaders).toEqual({ 'Set-Cookie': REDACTED_SECRET })
    expect(detail).not.toHaveProperty('body')
    const withBody = await traceNetworkRequest(handle, '0', { body: true })
    expect(withBody.body).toBe(`{"rejected":"${REDACTED_SECRET}"}`)
  })
})

/** What each row that typed into `#password` typed, read straight from the rows: the last argument, or the text Python records beside its characters. */
function typedIntoPasswordField(handle: TraceHandle): string[] {
  return traceStateOf(handle)
    .data.trace.commands.filter((command) => command.selector === '#password')
    .map((command) => command.args[command.args.length - 1])
    .map((arg) =>
      typeof arg === 'object' && arg !== null
        ? (arg as { text?: unknown }).text
        : arg
    )
    .filter((text): text is string => typeof text === 'string')
}

describe.each(fixtures)('default redaction over $zipName', ({ zipName }) => {
  // The login page prints its demo password as instructions, so only what this run typed is a secret the trace can know.
  it('returns none of the passwords the run typed', async () => {
    const raw = await openFixture(zipName, { redact: false })
    const typed = typedIntoPasswordField(raw)
    expect(leaked(await everyResult(raw), typed)).toEqual(typed)
    expect(
      leaked(await everyResult(await openFixture(zipName)), typed)
    ).toEqual([])
  })
})

describe('redaction of what the reviewers probed', () => {
  const LONG = 'sk-live-0123456789abcdefghijklmnopqrstuvwxyz'
  const KEYED = 'keysSecret3'

  function openProbeTrace(redact = true): Promise<TraceHandle> {
    const rows = [
      { command: 'click', selector: '#password', args: [] },
      { command: 'keys', args: [KEYED] },
      { command: 'keys', args: ['Enter'] },
      {
        command: 'setValue',
        selector: '#pin-code',
        args: ['#pin-code', ['Super', 'Secret9']]
      },
      { command: 'setValue', selector: '#password', args: ['#password', LONG] },
      { command: 'assert.equal', args: [LONG, LONG] }
    ]
    return openWritten(
      {
        mutations: [
          {
            type: 'childList',
            addedNodes: [
              { type: 'input', props: { type: 'password', id: 'pin-code' } }
            ],
            removedNodes: [],
            timestamp: START
          }
        ],
        commands: rows.map((row, at) => ({
          ...row,
          startTime: START + 100 * (at + 1),
          timestamp: START + 100 * (at + 1) + 50
        })),
        consoleLogs: [
          {
            type: 'error',
            args: [`login with ${KEYED} failed`],
            timestamp: START + 260,
            source: 'browser'
          }
        ],
        networkRequests: [
          {
            id: 'q',
            url: `${ORIGIN}/search?q=${KEYED}`,
            method: 'GET',
            type: 'fetch',
            startTime: START + 270,
            timestamp: START + 270,
            endTime: START + 280,
            status: 200
          }
        ],
        startTime: START
      },
      { redact }
    )
  }

  // A value typed in parts is recorded in parts, so its second part stands for it.
  const SECRETS = [LONG, LONG.slice(0, 20), KEYED, 'Secret9']

  it('returns each of them when redaction is off, so the trace exercises each one', async () => {
    const results = await everyResult(await openProbeTrace(false))
    expect(leaked(results, SECRETS)).toEqual(SECRETS)
  })

  it('returns none of them from any query, the start of a cut title included', async () => {
    const results = await everyResult(await openProbeTrace())
    expect(leaked(results, SECRETS)).toEqual([])
    expect(JSON.stringify(results)).toContain('Enter')
  })

  it('matches searches against the masked text, so a search cannot find a password', async () => {
    const handle = await openProbeTrace()
    expect(traceConsole(handle, { text: 'keysSecret' }).total).toBe(0)
    expect(traceConsole(handle, { text: REDACTED_SECRET }).total).toBe(1)
    expect(traceNetwork(handle, { url: 'keysSecret' }).total).toBe(0)
    expect(traceNetwork(handle, { url: REDACTED_SECRET }).total).toBe(1)
  })
})

describe('openTrace', () => {
  it('redacts nothing when the trace typed nothing into a password field', async () => {
    const handle = await openWritten({
      commands: [
        {
          command: 'setValue',
          selector: '#search',
          args: ['#search', 'shoes'],
          startTime: START,
          timestamp: START + 10
        }
      ],
      startTime: START
    })
    expect(traceActionDetail(handle, 'call@1').args).toBe('["#search","shoes"]')
  })
})
