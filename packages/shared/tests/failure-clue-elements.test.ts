import { describe, expect, it } from 'vitest'
import {
  FAILURE_CLUE,
  failureClues,
  type CommandLog,
  type FailureClue,
  type NetworkRequest
} from '../src/index.js'

const page = (...lines: string[]) =>
  ['[Page: Shop — http://shop.test/settings]', ...lines].join('\n  ')

const cluesFor = (
  message: string,
  extra: Partial<CommandLog> = {}
): FailureClue[] => {
  const failed: CommandLog = {
    command: 'toHaveText',
    args: ['Hello World!', { wait: 2000 }],
    startTime: 5000,
    timestamp: 7000,
    error: { name: 'Error', message },
    snapshotText: page(),
    ...extra
  }
  return failureClues(failed, {
    commands: [failed],
    networkRequests: [],
    consoleLogs: []
  })
}

const headlines = (clues: FailureClue[]) => clues.map((clue) => clue.headline)

describe('failureClues: which element a failed row was about', () => {
  it('is the one the error names, not the expected text', () => {
    expect(
      headlines(
        cluesFor(
          'Can\'t call getText on element with selector "#finish h4" because element wasn\'t found'
        )
      )
    ).toEqual(['Nothing matched #finish h4 on /settings'])
  })

  it('is the one the error names, not the one before it', () => {
    expect(
      headlines(
        cluesFor(
          'Can\'t call getText on element with selector "#finish h4" because element wasn\'t found',
          { command: 'getText', args: ['#start'], selector: '#start' }
        )
      )
    ).toEqual(['Nothing matched #finish h4 on /settings'])
  })

  it('is never an expected value', () => {
    expect(headlines(cluesFor('no such element'))).toEqual([
      'Nothing matched the element on /settings'
    ])
  })
})

describe('failureClues: an element that never reached a state', () => {
  it('says the page was still loading when it showed so', () => {
    const clues = cluesFor(
      'Expect $(`#finish`) to be displayed\n\nExpected: "displayed"\nReceived: "not displayed"',
      {
        command: 'toBeDisplayed',
        args: [{ wait: 2000 }],
        snapshotText: page('statictext "Loading..."')
      }
    )
    expect(clues).toHaveLength(1)
    expect(clues[0]).toMatchObject({
      kind: FAILURE_CLUE.MISSING_ELEMENT,
      headline: '#finish was never displayed on /settings',
      detail: 'The page still said "Loading..." when the test failed.'
    })
  })

  it('is reported once', () => {
    expect(
      headlines(
        cluesFor(
          'Expect $(`#ready`) to be existing\n\nExpected: "existing"\nReceived: "not existing"',
          { command: 'toBeExisting', args: [{ wait: 2000 }] }
        )
      )
    ).toEqual(['Nothing matched #ready on /settings'])
  })

  it('is disabled or read-only when it takes no input', () => {
    const [clue] = cluesFor(
      'invalid element state: Element is not currently interactable and may not be manipulated',
      { command: 'setValue', args: ['#save', 'x'], selector: '#save' }
    )
    expect(clue.kind).toBe(FAILURE_CLUE.DISABLED_ELEMENT)
    expect(clue.headline).toBe('#save is disabled or read-only')
  })
})

describe('failureClues: a count that differs', () => {
  it('says how many elements matched', () => {
    expect(
      headlines(
        cluesFor(
          'Expect $$(`#table1 tbody tr`) to be elements array of size\n\nExpected: 5\nReceived: 4',
          { command: 'toBeElementsArrayOfSize', args: [5, { wait: 2000 }] }
        )
      )
    ).toEqual(['#table1 tbody tr matched 4 elements where the test expected 5'])
  })
})

describe('failureClues: what WebDriver bindings report', () => {
  it.each([
    [
      'Waiting for element to be located By(css selector, #late)\nWait timed out after 2201ms',
      'Nothing matched #late on /settings'
    ],
    [
      "Timed out after 2.0s waiting for visibility_of_element_located(('id', 'late'))",
      '#late was never displayed on /settings'
    ],
    [
      "Timed out after 2.0s waiting for presence_of_element_located(('id', 'late'))",
      'Nothing matched #late on /settings'
    ]
  ])('a wait that ended: %s', (message, headline) => {
    expect(
      headlines(
        cluesFor(message, {
          command: 'waitForExist',
          args: [],
          selector: '#late'
        })
      )
    ).toEqual([headline])
  })

  it('names an id the driver was sent as css', () => {
    expect(
      headlines(
        cluesFor(
          'no such element: Unable to locate element: {"method":"css selector","selector":"*[id="user"]"}\n  (Session info: chrome)',
          { command: 'findElement', args: ['By.css selector'] }
        )
      )
    ).toEqual(['Nothing matched #user on /settings'])
  })

  it('names a link by its text, which no selector says', () => {
    expect(
      headlines(
        cluesFor(
          'no such element: Unable to locate element: {"method":"link text","selector":"Log out"}\n  (Session info: chrome)',
          { command: 'findElement', args: [{ using: 'link text' }] }
        )
      )
    ).toEqual(['Nothing matched link text "Log out" on /settings'])
  })

  it('names the covered element by its tag when the row has no selector', () => {
    expect(
      headlines(
        cluesFor(
          'element click intercepted: Element <a href="" id="restart" data-wdio-ref="3">...</a> is not clickable at point (1, 2). Other element would receive the click: <div class="modal" data-wdio-ref="4">...</div>',
          { command: 'click', args: [] }
        )
      )
    ).toEqual([
      '<div class="modal"> covers <a id="restart">, so the click could not reach it'
    ])
  })

  it('reads the two values of a pytest assert', () => {
    expect(
      headlines(
        cluesFor(
          "assert 'Status Codes' == 'Orders'\n  \n  - Orders\n  + Status Codes",
          { command: 'assert.equal', args: ['driver.title == "Orders"'] }
        )
      )
    ).toEqual(['The test got "Status Codes" where it expected "Orders"'])
  })
})

describe('failureClues: a page the test has left', () => {
  const goto = (path: string, at: number): CommandLog => ({
    command: 'url',
    args: [`http://shop.test${path}`],
    startTime: at,
    timestamp: at + 400
  })
  const failed: CommandLog = {
    command: 'assert.equal',
    args: [4, 5],
    startTime: 3000,
    timestamp: 3010,
    error: { name: 'Error', message: 'Expected: 5\nReceived: 4' },
    snapshotText: page()
  }
  const request = (extra: Partial<NetworkRequest>): NetworkRequest => ({
    id: '1',
    url: 'http://shop.test/broken',
    method: 'GET',
    type: 'document',
    status: 500,
    timestamp: 1010,
    startTime: 1010,
    endTime: 1100,
    ...extra
  })
  const kinds = (networkRequests: NetworkRequest[]) =>
    failureClues(failed, {
      commands: [goto('/broken', 1000), goto('/orders', 2000), failed],
      networkRequests,
      consoleLogs: []
    }).map((clue) => clue.kind)

  it('is not blamed for what it failed to load', () => {
    expect(kinds([request({})])).toEqual([FAILURE_CLUE.VALUE_DIFFERS])
  })

  it('is still blamed for a change it failed to save', () => {
    expect(kinds([request({ method: 'POST', type: 'fetch' })])).toContain(
      FAILURE_CLUE.FAILED_REQUEST
    )
  })

  it('has no script pending once the page it loaded for is up', () => {
    expect(
      kinds([
        request({
          type: 'script',
          status: 200,
          startTime: 2100,
          endTime: 9000
        })
      ])
    ).toEqual([FAILURE_CLUE.VALUE_DIFFERS])
  })
})

describe('failureClues: a page that never finished loading', () => {
  it('is said beside a value the test read from it', () => {
    expect(
      headlines(
        cluesFor('Expected: true\nReceived: false', {
          command: 'assert.equal',
          args: [false, true],
          snapshotText: page('statictext "Loading..."')
        })
      )
    ).toEqual(['The page still said "Loading..." when the test failed'])
  })

  it('is not read into a sentence that starts with such a word', () => {
    expect(
      cluesFor('Expected: true\nReceived: false', {
        command: 'assert.equal',
        args: [false, true],
        snapshotText: page('heading[2] "Working hours"')
      })
    ).toEqual([])
  })
})

describe('failureClues: a locator that matched several elements', () => {
  it('says how many it matched and names it, to show them on the page', () => {
    const [clue] = cluesFor(
      'strict mode violation: `$("#boxes input")` resolved to 2 elements, expected 1.\nUse `$$("#boxes input")` to work with all matches',
      { command: 'url', args: ['http://shop.test/settings'] }
    )
    expect(clue).toMatchObject({
      kind: FAILURE_CLUE.AMBIGUOUS_LOCATOR,
      headline:
        '#boxes input matched 2 elements on /settings, and the step needs exactly one',
      matched: '#boxes input'
    })
  })
})
