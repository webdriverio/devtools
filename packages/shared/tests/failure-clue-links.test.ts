import { describe, expect, it } from 'vitest'
import {
  FAILURE_CLUE,
  namesACause,
  type CommandLog,
  type ConsoleLog,
  type FailureEvidence
} from '../src/index.js'
import {
  APP,
  cluesFor,
  command,
  failing,
  page,
  pageError,
  request
} from './failure-scene.js'

const THROWN = "TypeError: Cannot read properties of undefined (reading 'id')"

/** The page load that every scene starts from. */
const opened = (path: string, at = 1000, ...lines: string[]) =>
  command('url', at, {
    args: [`${APP}${path}`],
    snapshotText: page(path, ...lines)
  })
const loaded = (path: string, at = 1000, status = 200) =>
  request(path, at + 5, { type: 'document', status })

const missing = (...lines: string[]) =>
  failing('no such element', { snapshotText: page('/orders', ...lines) })
const wrongText = (...lines: string[]) =>
  failing('Expected: "Gallery"\nReceived: "Pictures"', {
    command: 'expect.toHaveText',
    snapshotText: page('/orders', 'heading "Pictures"', ...lines)
  })

interface Scene extends Partial<FailureEvidence> {
  failed: CommandLog
}

const causeOf = ({ failed, ...evidence }: Scene) => {
  const [first] = cluesFor(failed, evidence)
  return first && namesACause(first) ? first.headline : undefined
}

const onOrders = (
  failed: CommandLog,
  requests: FailureEvidence['networkRequests'] = [],
  consoleLogs: ConsoleLog[] = [],
  ...steps: CommandLog[]
): Scene => ({
  failed,
  commands: [opened('/orders'), ...steps],
  networkRequests: [loaded('/orders'), ...requests],
  consoleLogs
})

const NOT_FOUND = 'Nothing matched #save on /orders'

const suggestedFor = (...lines: string[]) =>
  cluesFor(
    failing('no such element', {
      command: 'click',
      snapshotText: page('/', ...lines)
    })
  )[0].suggestions?.map(({ selector }) => selector)

describe('failureClues: elements offered for a locator that matched none', () => {
  const links = ['Home', 'Orders', 'Help', 'About'].map(
    (name) => `link "${name}"  →  a*=${name}`
  )

  it('offers the few of the likeliest kind when none is alike', () => {
    expect(suggestedFor(...links, 'button "Print"  →  #print')).toEqual([
      '#print'
    ])
  })

  it('offers none out of many that are not alike', () => {
    expect(suggestedFor(...links)).toBeUndefined()
  })
})

describe('failureClues: an innocent bystander is not the cause', () => {
  it.each<[string, Scene, string | undefined]>([
    [
      'an error the page threw while loading',
      onOrders(missing('heading "Orders"'), [], [pageError(THROWN, 1100)]),
      NOT_FOUND
    ],
    [
      'an error thrown before the click, when a like element is there',
      onOrders(
        missing('button "Save order"  →  #save-order'),
        [],
        [pageError(THROWN, 3100)],
        command('click', 3000)
      ),
      NOT_FOUND
    ],
    [
      "a warning of the browser's own",
      onOrders(
        missing(),
        [],
        [
          pageError(
            'Uncaught ResizeObserver loop completed with undelivered notifications.',
            3100
          )
        ],
        command('click', 3000)
      ),
      NOT_FOUND
    ],
    [
      'a sign-in check refused as the page loaded',
      onOrders(missing('heading "Orders"'), [
        request('/api/me', 1100, { status: 401 })
      ]),
      NOT_FOUND
    ],
    [
      'a background call the server failed, beside text it already showed',
      onOrders(wrongText(), [
        request('/api/notifications', 1100, { status: 500 })
      ]),
      undefined
    ],
    [
      'a slow request the page has always had, beside text it already showed',
      onOrders(wrongText(), [
        request('/api/ads', 1100, { status: undefined, endTime: undefined })
      ]),
      undefined
    ],
    [
      'a picture that is not there',
      onOrders(wrongText(), [
        request('/hero.jpg', 1100, { status: 404, type: 'document' })
      ]),
      undefined
    ],
    [
      'an optional file that is not there',
      onOrders(wrongText(), [
        request('/config.local.json', 1100, { status: 404 })
      ]),
      undefined
    ],
    [
      'a page that failed, left by a link',
      {
        failed: wrongText(),
        commands: [opened('/broken'), command('click', 2000)],
        networkRequests: [loaded('/broken', 1000, 500), loaded('/orders', 2000)]
      },
      undefined
    ],
    [
      'a call that failed on a page left by a link',
      {
        failed: wrongText(),
        commands: [opened('/start'), command('click', 3000)],
        networkRequests: [
          loaded('/start'),
          request('/api/news', 2900, { status: 500 }),
          loaded('/orders', 3000)
        ]
      },
      undefined
    ],
    [
      'a failed page with no row for the load that followed it',
      {
        failed: { ...wrongText(), snapshotText: undefined },
        commands: [],
        networkRequests: [loaded('/broken', 1000, 500), loaded('/orders', 2000)]
      },
      undefined
    ],
    [
      'a failed page, when the look at the page came one page late',
      {
        failed: { ...wrongText(), snapshotText: page('/next') },
        commands: [],
        networkRequests: [loaded('/broken', 1000, 500), loaded('/orders', 2000)]
      },
      undefined
    ],
    [
      'a call of the page left, when the app then changed its address itself',
      {
        failed: { ...wrongText(), snapshotText: page('/orders/7') },
        commands: [opened('/start'), command('click', 3000)],
        networkRequests: [
          loaded('/start'),
          request('/api/news', 2900, { status: 500 }),
          loaded('/orders', 3000)
        ]
      },
      undefined
    ],
    [
      'an error thrown on a page left by a link',
      {
        failed: missing(),
        commands: [opened('/start'), command('click', 3000)],
        networkRequests: [loaded('/start'), loaded('/orders', 3010)],
        consoleLogs: [pageError(THROWN, 1200)]
      },
      NOT_FOUND
    ],
    [
      'help text the test read, which names an error',
      {
        failed: failing(
          'Expected: "Welcome"\nReceived: "If the password is wrong you see an error."',
          {
            command: 'expect.toHaveText',
            snapshotText: page(
              '/orders',
              'text "If the password is wrong you see an error."'
            )
          }
        ),
        commands: [
          opened(
            '/orders',
            1000,
            'text "If the password is wrong you see an error."'
          )
        ]
      },
      undefined
    ],
    [
      'help text on a page never seen before',
      onOrders(
        failing('no such element', {
          snapshotText: page(
            '/other',
            'text "This is where you can sign in to the secure area. Enter your name and password. If they are wrong you should see error messages."'
          )
        })
      ),
      'Nothing matched #save on /other'
    ],
    [
      'an alert that says the step worked',
      onOrders(
        missing('alert "Your changes are saved"'),
        [],
        [],
        command('click', 3000)
      ),
      NOT_FOUND
    ]
  ])('%s', (_scene, scene, cause) => {
    expect(causeOf(scene)).toBe(cause)
  })

  it('is still listed below what the failed step itself says', () => {
    const scene = onOrders(
      wrongText(),
      [request('/api/me', 1100, { status: 401 })],
      [pageError(THROWN, 1200)]
    )
    expect(
      cluesFor(scene.failed, scene).map(({ headline }) => headline)
    ).toEqual([
      'The test got "Pictures" where it expected "Gallery"',
      'GET /api/me answered 401',
      `The page threw ${THROWN}`
    ])
  })

  it('shows an alert in any language that the step brought up', () => {
    const scene = onOrders(
      missing('alert "Anmeldung fehlgeschlagen ×"'),
      [],
      [],
      command('click', 3000)
    )
    const [first, second] = cluesFor(scene.failed, scene)
    expect(first.headline).toBe(NOT_FOUND)
    expect(second).toMatchObject({
      kind: FAILURE_CLUE.PAGE_MESSAGE,
      headline: 'The page showed the alert "Anmeldung fehlgeschlagen"'
    })
  })
})

describe('failureClues: evidence tied to the failure is the cause', () => {
  it.each<[string, Scene, string]>([
    [
      'the page itself failed',
      {
        failed: missing(),
        commands: [opened('/orders')],
        networkRequests: [loaded('/orders', 1000, 404)]
      },
      'GET /orders answered 404'
    ],
    [
      'the server broke while the page loaded',
      onOrders(missing('heading "Orders"'), [
        request('/api/orders', 1100, { status: 500 })
      ]),
      'GET /api/orders answered 500'
    ],
    [
      'the last click was refused',
      onOrders(
        missing('heading "Orders"'),
        [request('/api/orders/7', 3010, { status: 404 })],
        [],
        command('click', 3000)
      ),
      'GET /api/orders/7 answered 404'
    ],
    [
      'the last click threw',
      onOrders(
        missing('heading "Orders"'),
        [],
        [pageError(THROWN, 3010)],
        command('clickElement', 3000)
      ),
      `The page threw ${THROWN}`
    ],
    [
      'an error left the page empty',
      onOrders(missing(), [], [pageError(THROWN, 1100)]),
      `The page threw ${THROWN}`
    ],
    [
      'a call that failed, when the page has other buttons than the one it lacks',
      onOrders(
        missing('link "Home"  →  a*=Home', 'button "Print"  →  button*=Print'),
        [request('/api/orders', 1100, { status: 500 })]
      ),
      'GET /api/orders answered 500'
    ],
    [
      'a request still open after the click, beside the old text',
      onOrders(
        wrongText(),
        [request('/api/save', 3100, { status: undefined, endTime: undefined })],
        [],
        command('click', 3000)
      ),
      'GET /api/save had not answered when the test failed'
    ],
    [
      'a request still open, when the element it brings is not there yet',
      onOrders(missing('heading "Orders"'), [
        request('/api/orders', 1100, { status: undefined, endTime: undefined })
      ]),
      'GET /api/orders had not answered when the test failed'
    ],
    [
      'an error left the page loading',
      onOrders(missing('text "Loading..."'), [], [pageError(THROWN, 1100)]),
      `The page threw ${THROWN}`
    ],
    [
      'a refusal sent the page to the login',
      {
        failed: failing('no such element', { snapshotText: page('/login') }),
        commands: [opened('/orders')],
        networkRequests: [
          loaded('/orders'),
          request('/api/session', 1100, { status: 401 }),
          request('/login', 1400, { type: 'document' })
        ]
      },
      'GET /api/session answered 401'
    ],
    [
      'a refusal the page reports',
      onOrders(missing('text "You are not authorised, access denied"'), [
        request('/api/orders', 1100, { status: 403 })
      ]),
      'GET /api/orders answered 403'
    ],
    [
      'a save that failed on the page before',
      {
        failed: wrongText(),
        commands: [
          opened('/new'),
          command('click', 2000),
          opened('/orders', 3000)
        ],
        networkRequests: [
          loaded('/new'),
          request('/api/orders', 2010, { method: 'POST', status: 500 }),
          loaded('/orders', 3000)
        ]
      },
      'POST /api/orders answered 500'
    ],
    [
      'the app says a field is missing',
      onOrders(
        missing('heading "Orders"', 'text "Email is required"'),
        [],
        [],
        command('click', 3000)
      ),
      'The page said "Email is required"'
    ],
    [
      'the option asked for is not in the list',
      onOrders(
        failing('Option with text "Option 3" not found.', {
          command: 'selectByVisibleText',
          args: ['Option 3'],
          selector: undefined
        })
      ),
      'The list has no option with text "Option 3"'
    ]
  ])('%s', (_scene, scene, cause) => {
    expect(causeOf(scene)).toBe(cause)
  })
})
