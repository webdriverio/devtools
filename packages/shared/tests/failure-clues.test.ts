import { describe, expect, it } from 'vitest'
import {
  FAILURE_CLUE,
  failedCommands,
  failedStepRow,
  failureClues,
  driverMessage,
  failureValues,
  repeatedFailures,
  type CommandLog,
  type FailureEvidence
} from '../src/index.js'
import {
  cluesFor,
  command,
  failing,
  mismatch,
  page,
  pageError,
  request
} from './failure-scene.js'

describe('failureClues', () => {
  it('blames no script the browser dropped because the page moved on', () => {
    const clues = cluesFor(mismatch('Welcome', 'Sign in'), {
      networkRequests: [
        request('/static/app.js', 4000, { type: 'other', status: 0 }),
        request('/login', 4100, { type: 'document' })
      ]
    })

    expect(clues.map((clue) => clue.kind)).not.toContain('failed-request')
  })

  it('names a script the browser refused, which is recorded without its type', () => {
    const [clue] = cluesFor(mismatch('Welcome', 'Loading...'), {
      networkRequests: [
        request('/static/app.js', 4000, {
          type: 'other',
          status: 0,
          statusText: 'net::ERR_ABORTED'
        })
      ]
    })

    expect(clue.headline).toBe('GET /static/app.js failed: net::ERR_ABORTED')
  })

  it("never calls an element by the driver's own id for it", () => {
    const [clue] = cluesFor({
      ...failing('element not interactable'),
      command: 'elementClick',
      args: ['f.6CB2.d.55F6.e.78'],
      selector: undefined
    })
    expect(clue.headline).toBe(
      'the element is in the page but hidden or without a size'
    )
  })

  it('names the element that took the click', () => {
    const [clue] = cluesFor(
      failing(
        'element click intercepted: Element <button id="save"> is not clickable at point (1, 2). Other element would receive the click: <div id="banner" data-wdio-ref="20">...</div>'
      )
    )
    expect(clue.kind).toBe(FAILURE_CLUE.INTERCEPTED)
    expect(clue.headline).toBe(
      '<div id="banner"> covers #save, so the click could not reach it'
    )
  })

  it.each([
    ['stale element reference: gone', FAILURE_CLUE.STALE_ELEMENT],
    ['element not interactable', FAILURE_CLUE.HIDDEN_ELEMENT],
    [
      'Element <div id="finish"> did not become interactable',
      FAILURE_CLUE.HIDDEN_ELEMENT
    ],
    ['invalid session id', FAILURE_CLUE.BROWSER_GONE],
    ['Cannot locate option with text: Option 9', FAILURE_CLUE.MISSING_ELEMENT],
    [
      'Timed out while waiting for element <#save> to be visible for 3000 milliseconds. - expected "visible" but got: "not visible" (3048ms)',
      FAILURE_CLUE.MISSING_ELEMENT
    ],
    [
      'unknown error: net::ERR_CONNECTION_REFUSED',
      FAILURE_CLUE.NAVIGATION_FAILED
    ],
    [
      "Can't call click on element because element wasn't found",
      FAILURE_CLUE.MISSING_ELEMENT
    ],
    ['no such element: Unable to locate element', FAILURE_CLUE.MISSING_ELEMENT],
    [
      'element ("#save") still not displayed after 5000ms',
      FAILURE_CLUE.MISSING_ELEMENT
    ]
  ])('reads %j as %s', (message, kind) => {
    expect(cluesFor(failing(message))[0].kind).toBe(kind)
  })

  it('offers what the page had where the locator matched nothing, nearest the last element used', () => {
    const [clue] = cluesFor(
      failing('no such element', {
        args: ['#login'],
        selector: '#login',
        snapshotText: page(
          '/login',
          'link "Home"  →  #home',
          'textbox "Password"  →  #password',
          'button "Sign in"  →  #sign-in'
        )
      }),
      { commands: [command('setValue', 100, { selector: '#password' })] }
    )
    expect(clue.headline).toBe('Nothing matched #login on /login')
    expect(clue.suggestions).toEqual([
      { label: 'button "Sign in"', selector: '#sign-in' },
      { label: 'link "Home"', selector: '#home' }
    ])
  })

  it('puts an element whose name is alike first, whatever its role', () => {
    const [clue] = cluesFor(
      failing('no such element', {
        args: ['#checkout-now'],
        selector: '#checkout-now',
        snapshotText: page(
          '/cart',
          'button "Close"  →  #close',
          'link "Checkout"  →  #checkout'
        )
      })
    )
    expect(clue.suggestions?.[0].selector).toBe('#checkout')
  })

  it('puts a failed request of the app above the element it left missing, with where the page went', () => {
    const clues = cluesFor(failing('no such element'), {
      networkRequests: [
        request('/api/profile', 4000, {
          status: 401,
          responseBody: '{"error":"expired"}'
        }),
        request('/login', 4020, { type: 'document' })
      ]
    })
    expect(clues.map((clue) => clue.kind)).toEqual([
      FAILURE_CLUE.FAILED_REQUEST,
      FAILURE_CLUE.MISSING_ELEMENT
    ])
    expect(clues[0]).toMatchObject({
      headline: 'GET /api/profile answered 401',
      detail: '{"error":"expired"} The page then went to /login.',
      requestId: '/api/profile@4000'
    })
  })

  it('leaves out a refused analytics beacon and a missing image', () => {
    expect(
      cluesFor(failing('Assertion failed'), {
        networkRequests: [
          request('https://stats.other.com/event', 4000, { status: 0 }),
          request('/logo.png', 4000, { status: 404, type: 'image' })
        ]
      })
    ).toEqual([])
  })

  it("counts an outage's other requests instead of listing them", () => {
    const clues = cluesFor(failing('Assertion failed'), {
      networkRequests: ['/a', '/b', '/c', '/d'].map((path) =>
        request(path, 4000, { status: 503 })
      )
    })
    expect(clues).toHaveLength(1)
    expect(clues[0].detail).toBe('3 other requests failed too.')
  })

  it('trusts a problem less with each step the test passed after it', () => {
    const evidence = {
      networkRequests: [request('/api/old', 100, { status: 500 })],
      consoleLogs: [pageError('TypeError: x is undefined', 4900)],
      commands: [command('click', 1000), command('click', 2000)]
    }
    expect(
      cluesFor(failing('Assertion failed'), evidence).map((clue) => clue.kind)
    ).toEqual([FAILURE_CLUE.PAGE_ERROR, FAILURE_CLUE.FAILED_REQUEST])
  })

  it("counts a later step under an adapter's own command name", () => {
    const after = (name: string) =>
      cluesFor(failing('Assertion failed'), {
        networkRequests: [request('/api/old', 100, { status: 500 })],
        consoleLogs: [pageError('TypeError: x is undefined', 4900)],
        commands: [command(name, 1000), command(name, 2000)]
      })
    expect(after('clickElement')).toEqual(after('click'))
    expect(after('sendKeysToElement')).toEqual(after('setValue'))
  })

  it("leaves out what another test's rows and requests recorded", () => {
    const failed = failing('Assertion failed', { testUid: 'second' })
    expect(
      cluesFor(failed, {
        commands: [command('url', 100, { testUid: 'first' })],
        networkRequests: [request('/api/orders', 200, { status: 500 })]
      })
    ).toEqual([])
  })

  it("starts a trace's evidence at the failed row's test, and at the scenario rather than its step", () => {
    const failed = failing('Assertion failed')
    const commands = [command('url', 100), command('click', 3000), failed]
    const group = (title: string, startTime: number, children: unknown[]) => ({
      group: { callId: title, title, startTime, endTime: 6000, children }
    })
    const evidence = (inner: unknown) =>
      ({
        commands,
        consoleLogs: [],
        networkRequests: [
          request('/api/first-test', 200, { status: 500 }),
          request('/api/own-test', 3005, { status: 500 })
        ],
        groups: [group('Feature', 0, [{ commandIndex: 0 }, inner])]
      }) as FailureEvidence
    const own = ['GET /api/own-test answered 500']
    const headlines = (inner: unknown) =>
      failureClues(failed, evidence(inner)).map((clue) => clue.headline)

    expect(
      headlines(
        group('saves', 2900, [{ commandIndex: 1 }, { commandIndex: 2 }])
      )
    ).toEqual(own)
    expect(
      headlines(
        group('Saving a name', 2900, [
          group('When I save', 2900, [{ commandIndex: 1 }]),
          group('Then it is saved', 4000, [{ commandIndex: 2 }])
        ])
      )
    ).toEqual(own)
    // A check inside a timed-out wait.
    expect(
      headlines(
        group('saves', 2900, [
          { commandIndex: 1, children: [{ commandIndex: 2 }] }
        ])
      )
    ).toEqual(own)
  })

  it("starts the evidence of a test's own error, which is no row, at that test", () => {
    const test = (title: string, startTime: number, endTime: number) => ({
      group: { callId: title, title, startTime, endTime, children: [] }
    })
    const headlines = (saves: ReturnType<typeof test>) =>
      failureClues(
        failedStepRow({ ...saves.group, error: 'Assertion failed' }),
        {
          commands: [command('url', 100), command('click', 3000)],
          consoleLogs: [],
          networkRequests: [
            request('/api/first-test', 200, { status: 500 }),
            request('/api/own-test', 3005, { status: 500 })
          ],
          groups: [test('first', 0, 2900), saves]
        }
      ).map((clue) => clue.headline)
    expect(headlines(test('saves', 2900, 6000))).toEqual([
      'GET /api/own-test answered 500'
    ])
    // Regression: one that failed before any command, at the moment the first test ended, was taken for that test.
    expect(headlines(test('saves', 2900, 2900))).toEqual([])
  })

  it('reports a request still unanswered when the wait gave up', () => {
    const [clue] = cluesFor(failing('still not displayed after 3000ms'), {
      networkRequests: [
        request('/api/orders', 2000, { status: undefined, endTime: undefined })
      ]
    })
    expect(clue.headline).toBe(
      'GET /api/orders had not answered when the test failed'
    )
    expect(clue.detail).toBe('Sent 3.0 s earlier.')
  })

  it('does not repeat a failed request the browser also logged', () => {
    const clues = cluesFor(failing('Assertion failed'), {
      networkRequests: [request('/api/orders', 4000, { status: 500 })],
      consoleLogs: [
        pageError(
          'Failed to load resource: the server responded with 500',
          4001
        )
      ]
    })
    expect(clues).toHaveLength(1)
  })

  it('says a placeholder was read before the page had finished', () => {
    const [clue] = cluesFor(mismatch("'3 orders'", "'Loading...'"))
    expect(clue.kind).toBe(FAILURE_CLUE.READ_TOO_EARLY)
    expect(clue.advice).toContain('Wait for')
  })

  it('finds the data the page received and did not show', () => {
    const [clue] = cluesFor(mismatch('3', '0'), {
      commands: [command('$$', 4900, { args: ['.order'] })],
      networkRequests: [
        request('/api/orders', 4000, {
          responseBody: '{"items":[{"id":1},{"id":2},{"id":3}]}'
        })
      ]
    })
    expect(clue.headline).toBe(
      'GET /api/orders returned 3 entries in "items", but the page showed 0'
    )
  })

  it('does not name a list of the same length that the check has nothing to do with', () => {
    const [clue] = cluesFor(mismatch('3', '0'), {
      commands: [command('$$', 4900, { args: ['.order'] })],
      networkRequests: [
        request('/api/flags', 4000, {
          responseBody: '{"items":[{"id":1},{"id":2},{"id":3}]}'
        })
      ]
    })
    expect(clue.kind).toBe(FAILURE_CLUE.VALUE_DIFFERS)
  })

  it('calls a request that failed only after the check still open', () => {
    const kinds = cluesFor(mismatch('Welcome', 'Loading...'), {
      networkRequests: [
        request('/api/orders', 1000, { endTime: 9000, status: 500 })
      ]
    }).map((clue) => clue.kind)
    expect(kinds).toContain(FAILURE_CLUE.PENDING_REQUEST)
    expect(kinds).not.toContain(FAILURE_CLUE.FAILED_REQUEST)
  })

  it('does not say so of data that arrived after the check failed', () => {
    const kinds = cluesFor(mismatch('3', '0'), {
      networkRequests: [
        request('/api/orders', 4000, {
          endTime: 9000,
          responseBody: '{"items":[{"id":1},{"id":2},{"id":3}]}'
        })
      ]
    }).map((clue) => clue.kind)
    expect(kinds).toContain(FAILURE_CLUE.PENDING_REQUEST)
    expect(kinds).not.toContain(FAILURE_CLUE.DATA_NOT_SHOWN)
  })

  it("does not read a matcher's expected value and options as what it got", () => {
    const thrown = command('expect.toHaveText', 5000, {
      args: ['Your username is invalid!', { wait: 500 }],
      error: { name: 'Error', message: 'no such window' }
    })
    expect(failureValues(thrown)).toEqual({})
    expect(cluesFor(thrown).map((clue) => clue.kind)).not.toContain(
      FAILURE_CLUE.PAGE_MESSAGE
    )
  })

  it("points at the expectation when the page shows the server's own value", () => {
    const [clue] = cluesFor(mismatch('"Hi, Ada Lovelace"', '"Hi, Ada"'), {
      networkRequests: [
        request('/api/me', 4000, { responseBody: '{"name":"Ada"}' })
      ]
    })
    expect(clue.kind).toBe(FAILURE_CLUE.VALUE_DIFFERS)
    expect(clue.detail).toContain('name is "Ada" in GET /api/me')
  })

  it.each([
    ['"Save  changes"', '"Save changes"', 'whitespace'],
    ['"Save"', '"SAVE"', 'letter case']
  ])('says %s and %s differ only in %s', (expected, actual, how) => {
    expect(cluesFor(mismatch(expected, actual))[0].detail).toContain(how)
  })

  it("repeats the app's own error message unless the test expected it", () => {
    expect(
      cluesFor(mismatch('"Signed in"', '"Your username is invalid!"'))[0]
    ).toMatchObject({
      kind: FAILURE_CLUE.PAGE_MESSAGE,
      headline: 'The page said "Your username is invalid!"'
    })
    expect(
      cluesFor(
        mismatch('"Your username is invalid"', '"Your username is invalid!"')
      ).map((clue) => clue.kind)
    ).toEqual([FAILURE_CLUE.VALUE_DIFFERS])
  })

  it("leaves out the sign that closes the app's message", () => {
    expect(
      cluesFor(mismatch('"Signed in"', '"Your username is invalid! ×"'))[0]
        .headline
    ).toBe('The page said "Your username is invalid!"')
  })

  it('is empty when nothing recorded explains the failure', () => {
    expect(cluesFor(failing('Assertion failed'))).toEqual([])
  })

  it('stays fast on a large response body', () => {
    const body = JSON.stringify({
      rows: Array.from({ length: 9000 }, (_, id) => ({
        id,
        name: `row ${id}`
      }))
    })
    const started = performance.now()
    cluesFor(mismatch('7', '0'), {
      networkRequests: Array.from({ length: 20 }, (_, at) =>
        request(`/api/${at}`, 4000, { responseBody: body })
      )
    })
    expect(performance.now() - started).toBeLessThan(1000)
  })
})

describe('failureValues', () => {
  it('reads a value in single quotes that goes over several lines', () => {
    expect(
      failureValues(
        failing("No match\n\nExpected: /secure/\nReceived: 'It is invalid!\n×'")
      )
    ).toEqual({ expected: '/secure/', actual: 'It is invalid!\n×' })
  })

  const values = (message: string, extra: Partial<CommandLog> = {}) =>
    failureValues(failing(message, extra))

  it('reads each way an adapter states them', () => {
    expect(values('Expected: 3\nReceived: 0')).toEqual({
      expected: 3,
      actual: 0
    })
    expect(
      values('  Expected: StringContaining "secure"\n  Received: "login"')
    ).toEqual({ expected: 'secure', actual: 'login' })
    expect(
      values(
        'Testing if x - expected "contains text \'Paid\'" but got: "Due" (12ms)'
      )
    ).toEqual({ expected: 'Paid', actual: 'Due' })
    expect(
      values('', {
        error: undefined,
        command: 'assert',
        result: { passed: false, expected: 'a', actual: 'b' }
      })
    ).toEqual({ expected: 'a', actual: 'b' })
  })

  // Regression: texts of several lines stood in the error as the diff they are printed as.
  it('reads the two texts out of a diff', () => {
    const diff = (lines: string) =>
      values(
        `Expect $(\`#flash\`) to have text\n\n- Expected  - 1\n+ Received  + 2\n\n${lines}`
      )
    expect(
      diff('- secure area\n+ Your username is invalid!\n+ ×\n    at login.ts:9')
    ).toEqual({
      expected: 'secure area',
      actual: 'Your username is invalid!\n×'
    })
    expect(diff('  one\n- two\n+ 2\n  three')).toEqual({
      expected: 'one\ntwo\nthree',
      actual: 'one\n2\nthree'
    })
  })

  it('keeps a line of the text that starts with "at", and labels in it, as text', () => {
    const head = '- Expected  - 1\n+ Received  + 1\n\n'
    expect(
      values(
        `${head}  Meet us\n  at the station\n- Expected: 3 days\n+ Expected: 4 days`
      )
    ).toEqual({
      expected: 'Meet us\nat the station\nExpected: 3 days',
      actual: 'Meet us\nat the station\nExpected: 4 days'
    })
  })

  it('leaves a diff of nothing but an empty line as it is', () => {
    expect(
      values('- Expected  - 0\n+ Received  + 1\n\n  Hello\n  Bob\n+')
    ).toEqual({})
  })

  it('takes no text both sides share for what the browser said', () => {
    const error =
      'Expect $(`#x`) to have text\n\n- Expected  - 1\n+ Received  + 1\n\n  stale element rows skipped\n- a\n+ b'
    expect(driverMessage(failing(error))).not.toContain('stale')
  })

  it('leaves the diff of an object, and one cut short, as it is', () => {
    const head = '- Expected  - 1\n+ Received  + 1\n\n'
    expect(values(`${head}  Object {\n-   "a": 1,\n+   "a": 2,\n  }`)).toEqual(
      {}
    )
    expect(values(`${head}@@ -1,3 +1,3 @@\n  a\n- b\n+ c`)).toEqual({})
  })

  it('reads a quoted value that runs over several lines to its end', () => {
    expect(
      values(
        'Expected: StringContaining "You logged in"\nReceived: "Your password is invalid!\n×"\n    at login.ts:9'
      )
    ).toEqual({
      expected: 'You logged in',
      actual: 'Your password is invalid!\n×'
    })
    expect(values('Expected: "a"\nReceived: "cut\n    at x.ts')).toEqual({
      expected: 'a',
      actual: '"cut'
    })
  })

  it('takes the words of a wait that gave up for a value only in a wait', () => {
    const said = 'expected "visible" but got: "not visible" (12ms)'
    expect(
      values(`Timed out while waiting for element <#a> to be visible - ${said}`)
    ).toEqual({ expected: 'visible' })
    expect(
      values('Testing if x - expected "Saved" but got: "Not found" (12ms)')
    ).toEqual({ expected: 'Saved', actual: 'Not found' })
  })

  it("leaves out Nightwatch's wording for a value it never read", () => {
    expect(
      values(
        'Testing - expected "is visible" but got: "element could not be located"'
      )
    ).toEqual({ expected: 'is visible' })
  })
})

// Nightwatch's message for a missing part of a text says only that it is not there.
it.each([
  ['Welcome', 'Your password is invalid!'],
  ['Loading complete', 'Loading'],
  ['Saved', 'Error while saving']
])(
  'reads what an assertion about a part of a text found, for %s',
  (expected, actual) => {
    const read = (found: string) =>
      failureValues(
        failing(
          `Testing if element <#flash> contains text '${expected}' in 1000ms - expected "contains text '${expected}'" but got: "does not contain '${expected}'" (1005ms)`,
          {
            command: 'assert.textContains',
            result: { passed: false, expected, actual: found }
          }
        )
      )
    expect(read(actual)).toEqual({ expected, actual })
    // The adapter takes the message's own words when it could not read the text.
    expect(read(`does not contain '${expected}`)).toEqual({ expected })
  }
)

it("leaves Selenium's link to its documentation out of the option it names", () => {
  const [clue] = cluesFor(
    failing(
      'Could not locate element with visible text: Option 9; For documentation on this error, please visit: https://www.selenium.dev/errors',
      { selector: undefined }
    )
  )
  expect(clue.headline).toBe(
    'The list has no option with visible text "Option 9"'
  )
})

describe('failedCommands', () => {
  it('lists failed rows in time order without the polls inside a wait', () => {
    const late = failing('late')
    const early = failing('early', { startTime: 1, timestamp: 2, id: 7 })
    const poll = failing('poll', { startTime: 1, timestamp: 2, parentId: 7 })
    expect(failedCommands([late, poll, early, command('url', 0)])).toEqual([
      early,
      late
    ])
  })

  // Selenium's `findElement(x).click()` fails both with one error.
  it('lists a lookup and the action chained to it once', () => {
    const at = (name: string, ms: number, testUid = 'a') =>
      failing('no such element: #x', {
        command: name,
        startTime: ms,
        timestamp: ms + 9,
        testUid
      })
    const [alone, lookup, click] = [
      at('findElement', 1),
      at('findElement', 20),
      at('click', 21)
    ]
    const other = at('findElement', 40, 'b')
    expect(failedCommands([alone, lookup, click, other])).toEqual([
      alone,
      click,
      other
    ])
    // A parallel test's row between the two.
    const between = at('findElement', 20.5, 'b')
    expect(failedCommands([lookup, between, click])).toEqual([between, click])
    // A run that records its order starts the lookup after the click.
    const late = at('findElement', 22)
    expect(failedCommands([late, click])).toEqual([click])
    // A test that caught the click's error, then looked the element up by itself.
    const again = at('findElement', 60)
    expect(failedCommands([lookup, click, again])).toEqual([click, again])
  })

  // Regression: a trace's rows name no test, so the next test's own failed lookup was taken for the last one's.
  it('lists a lookup that failed after another command had ended', () => {
    const at = (command: string, startTime: number, timestamp: number) => ({
      ...failing('invalid session id', { command, startTime, timestamp }),
      testUid: undefined
    })
    const click = at('click', 0, 10)
    const next = at('findElement', 30, 35)
    expect(failedCommands([click, next])).toEqual([click, next])
    // As a trace writes a chained pair: end to end.
    const [lookup, chained] = [
      at('findElement', 100, 160),
      at('click', 160, 161)
    ]
    expect(failedCommands([lookup, chained])).toEqual([chained])
  })

  it('tells the waits of parallel workers apart, which number their rows alike', () => {
    const row = (testUid: string, selector: string, parentId?: number) =>
      failing('no such element', {
        id: parentId === undefined ? 1 : 2,
        parentId,
        selector,
        testUid
      })
    const poll = row('a', '#late', 1)
    expect([
      ...repeatedFailures([row('a', '#late'), poll, row('b', '#other')])
    ]).toEqual([poll])
  })
})

describe('a live run, whose rows carry no page snapshot', () => {
  const live = { snapshotText: undefined }
  const beacon = (at: number) =>
    request('https://298.log.stats.test/event', at, {
      type: 'xhr',
      status: 0,
      error: 'net::ERR_NAME_NOT_RESOLVED'
    })
  const visit = request('/login', 1000, { type: 'document' })
  const missing = failing(
    'Can\'t call click on element with selector "#save" because element wasn\'t found',
    live
  )

  it("knows the app's own site from the page it loaded, so a refused beacon explains nothing", () => {
    const clues = cluesFor(missing, {
      networkRequests: [visit, beacon(1100), beacon(1200), beacon(1300)]
    })

    expect(clues.map(({ kind }) => kind)).toEqual([
      FAILURE_CLUE.MISSING_ELEMENT
    ])
  })

  it('knows it when an earlier test loaded the page, and an embedded page came later', () => {
    const [first] = cluesFor(missing, {
      commands: [
        command('url', 1000, { testUid: 'earlier' }),
        command('click', 4000)
      ],
      networkRequests: [
        visit,
        request('https://ads.test/frame', 1200, { type: 'document' }),
        beacon(4100),
        request('/api/orders', 4200, { status: 500 })
      ]
    })

    expect(first.headline).toBe('GET /api/orders answered 500')
  })
})
