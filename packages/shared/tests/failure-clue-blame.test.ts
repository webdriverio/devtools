import { describe, expect, it } from 'vitest'
import {
  FAILURE_CLUE,
  failedLocator,
  failureClues,
  failureValues,
  namesACause,
  type CommandLog,
  type FailureEvidence
} from '../src/index.js'
import {
  APP,
  cluesFor,
  command,
  failing,
  mismatch,
  page,
  request
} from './failure-scene.js'

/** What a reader is told is the likely cause. */
const blamed = (failed: CommandLog, evidence: Partial<FailureEvidence> = {}) =>
  cluesFor(failed, evidence)
    .filter(namesACause)
    .map(({ headline }) => headline)

const nightwatchMismatch = (expected: string, got: string) =>
  failing(
    `Testing if element <#status> has text '${expected}' - expected "${expected}" but got: "${got}" (5021ms)`
  )

describe('failureClues: ordinary page text', () => {
  it.each([
    ['Connected', 'Disconnected'],
    ['Session active', 'Session deleted'],
    ['Saved', "Coupon wasn't found"],
    ['Shipped', 'Pending'],
    ['Processing fee: $3', 'Processing fee: $2'],
    ['Saving 10%', 'Saving 20%']
  ])('expected %j, got %j: blames nothing but the text', (expected, got) => {
    for (const failed of [
      mismatch(JSON.stringify(expected), JSON.stringify(got)),
      nightwatchMismatch(expected, got),
      failing(`expected '${got}' to equal '${expected}'`, {
        command: 'assert.equal',
        args: [got, expected]
      })
    ]) {
      const [clue] = cluesFor(failed)
      expect(clue.kind).toBe(FAILURE_CLUE.VALUE_DIFFERS)
      expect(blamed(failed)).toEqual([])
    }
  })

  it('still reads the state a matcher received, and the words around the values', () => {
    expect(cluesFor(mismatch('"displayed"', '"not displayed"'))[0].kind).toBe(
      FAILURE_CLUE.MISSING_ELEMENT
    )
    expect(
      cluesFor(
        failing(
          'Timed out while waiting for element <#save> to be present for 500 milliseconds. - expected "found" but got: "not found" (512ms)'
        )
      )[0].kind
    ).toBe(FAILURE_CLUE.MISSING_ELEMENT)
  })

  it.each(['Loading history', 'Fetching rights', 'Pending orders'])(
    'takes the heading %j for text of its own',
    (text) => {
      expect(
        cluesFor(mismatch('"Upload history"', JSON.stringify(text)))[0]?.kind
      ).not.toBe(FAILURE_CLUE.READ_TOO_EARLY)
    }
  )

  it.each([
    'Saving...',
    'Processing your order…',
    'Loading',
    'Please wait',
    'Loading orders…'
  ])('still reads %j as a page that was not ready', (text) => {
    expect(cluesFor(mismatch('"Saved"', JSON.stringify(text)))[0].kind).toBe(
      FAILURE_CLUE.READ_TOO_EARLY
    )
  })
})

describe('failureClues: what a response held', () => {
  const answering = (body: unknown) => ({
    networkRequests: [
      request('/api/me', 4000, { responseBody: JSON.stringify(body) })
    ]
  })

  it('takes no number inside a text for a count', () => {
    expect(
      blamed(
        mismatch('"Welcome, user2"', '"Welcome, user1"'),
        answering({ roles: ['a', 'b'] })
      )
    ).toEqual([])
  })

  it('names a list of rows as the cause, but not any list of that length', () => {
    const commands = [command('$$', 4900, { args: ['.order, .role'] })]
    const rows = answering({ orders: [{ id: 1 }, { id: 2 }] })
    expect(blamed(mismatch('2', '0'), { ...rows, commands })).toEqual([
      'GET /api/me returned 2 entries in "orders", but the page showed 0'
    ])
    expect(blamed(mismatch('"2 orders"', '"0 orders"'), rows)).toHaveLength(1)
    expect(
      blamed(mismatch('2', '0'), {
        ...answering({ roles: ['admin', 'staff'] }),
        commands
      })
    ).toEqual([])
  })

  it("does not blame the page for another row's value when it shows the server's own", () => {
    const orders = answering([{ status: 'Unpaid' }, { status: 'Paid' }])
    const [clue] = cluesFor(mismatch('"Paid"', '"Unpaid"'), orders)
    expect(clue.kind).toBe(FAILURE_CLUE.VALUE_DIFFERS)
    expect(clue.detail).toContain('status is "Unpaid"')
  })
})

describe('failureClues: requests that explain nothing', () => {
  it('a fetch the page itself cancelled', () => {
    expect(
      blamed(failing('Assertion failed'), {
        networkRequests: [
          request('/api/suggest', 4000, {
            status: 0,
            statusText: 'net::ERR_ABORTED'
          }),
          request('/api/search', 4000, {
            status: 0,
            error: 'NS_BINDING_ABORTED'
          })
        ]
      })
    ).toEqual([])
  })

  it('an answer still open: an event stream, or a poll that had been answered before', () => {
    expect(
      blamed(failing('Assertion failed'), {
        networkRequests: [
          request('/api/events', 1000, { endTime: undefined }),
          request('/api/poll?since=1', 1000),
          request('/api/poll?since=2', 1100, {
            status: undefined,
            endTime: undefined
          })
        ]
      })
    ).toEqual([])
  })

  it('still names a request answered only after the test had failed', () => {
    expect(
      blamed(failing('Assertion failed'), {
        networkRequests: [request('/api/slow', 1000, { endTime: 9000 })]
      })
    ).toEqual(['GET /api/slow had not answered when the test failed'])
  })

  it('a refusal the test expected', () => {
    const refused = (status: number) => ({
      networkRequests: [request('/api/login', 4000, { method: 'POST', status })]
    })
    const failed = mismatch('"Invalid credentials"', '"Wrong password"')
    expect(blamed(failed, refused(401))).toEqual([])
    expect(blamed(failed, refused(500))).toEqual([
      'POST /api/login answered 500'
    ])
  })

  it.each([
    ['http://www.shop.co.uk', 'https://stats.tracker.co.uk/event'],
    ['https://shop.github.io', 'https://tracker.github.io/event']
  ])('a beacon of another site on %s', (site, beacon) => {
    expect(
      blamed(failing('Assertion failed', { snapshotText: undefined }), {
        networkRequests: [
          request(`${site}/`, 100, { type: 'document' }),
          request(beacon, 4000, { status: 0 })
        ],
        commands: []
      })
    ).toEqual([])
  })

  it("still knows the app's own API host under such a suffix", () => {
    const failed = failing('Assertion failed', { snapshotText: undefined })
    expect(
      blamed(failed, {
        networkRequests: [
          request('http://www.shop.co.uk/', 100, { type: 'document' }),
          request('http://api.shop.co.uk/me', 4000, { status: 500 })
        ]
      })
    ).toEqual(['GET api.shop.co.uk/me answered 500'])
  })
})

describe('failureClues: text that was on the page anyway', () => {
  const missing = (...lines: string[]) =>
    failing('no such element', { snapshotText: page('/orders', ...lines) })
  const alert = 'button "Report an error"  →  #report'

  it('is not the cause on a page the test had only just reached', () => {
    const clues = cluesFor(missing(alert), {
      commands: [command('url', 100, { snapshotText: page('/login') })]
    })
    expect(clues[0].kind).toBe(FAILURE_CLUE.MISSING_ELEMENT)
  })

  it('is no clue when an earlier look at that page showed it', () => {
    const kinds = cluesFor(missing(alert), {
      commands: [
        command('url', 100, { snapshotText: page('/login') }),
        command('click', 200, { snapshotText: page('/orders?tab=1', alert) })
      ]
    }).map(({ kind }) => kind)
    expect(kinds).toEqual([FAILURE_CLUE.MISSING_ELEMENT])
  })

  it('says nothing went wrong when it counts no errors', () => {
    const kinds = cluesFor(missing('text "0 errors"', 'text "No errors"')).map(
      ({ kind }) => kind
    )
    expect(kinds).toEqual([FAILURE_CLUE.MISSING_ELEMENT])
  })
})

describe('failureClues: a test titled like a step', () => {
  it('still starts at its own title', () => {
    const failed = failing('Assertion failed')
    const commands = [command('url', 100), command('click', 3000), failed]
    const group = (title: string, startTime: number, children: unknown[]) => ({
      group: { callId: title, title, startTime, endTime: 6000, children }
    })
    const evidence = {
      commands,
      consoleLogs: [],
      networkRequests: [request('/api/first', 200, { status: 500 })],
      groups: [
        group('Orders', 0, [
          { commandIndex: 0 },
          group('when signed in shows orders', 2900, [
            { commandIndex: 1 },
            { commandIndex: 2 }
          ])
        ])
      ]
    } as FailureEvidence
    expect(failureClues(failed, evidence)).toEqual([])
  })
})

describe('failureClues: what it says', () => {
  it('shows the query when that is all that differs', () => {
    expect(
      cluesFor(mismatch(`"${APP}/login?next=a"`, `"${APP}/login?next=b"`))[0]
        .headline
    ).toBe('The page was at /login?next=b, not /login?next=a')
  })

  it('advises a look at the address only when nothing answered there', () => {
    const adviceFor = (code: string) =>
      cluesFor(failing(`unknown error: net::${code}`))[0].advice
    expect(adviceFor('ERR_CONNECTION_REFUSED')).toContain('running')
    expect(adviceFor('ERR_NAME_NOT_RESOLVED')).toContain('running')
    expect(adviceFor('ERR_CERT_AUTHORITY_INVALID')).toBeUndefined()
  })
})

describe('a crafted error message', () => {
  it.each([
    ['{"method":"a","selector":"', failedLocator],
    ['expected "', failureValues]
  ])('of %j over and over is read in linear time', (part, read) => {
    const timed = (length: number) => {
      const failed = failing(part.repeat(length / part.length), {
        selector: undefined
      })
      const started = performance.now()
      read(failed)
      return performance.now() - started
    }
    timed(10_000)
    // About 0.4 s when idle; a quadratic read takes minutes, so the room is for a busy machine.
    expect(timed(1_000_000)).toBeLessThan(5000)
  })
})
