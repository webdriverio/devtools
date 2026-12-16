import { describe, it, expect } from 'vitest'
import type { CommandLog, NetworkRequest } from '@wdio/devtools-shared'

import {
  collapseDuplicateRows,
  compareNetwork,
  finishedBefore,
  requestKey
} from '../src/components/workbench/compare/network-diff.js'
import { positionLabel } from '../src/components/workbench/compare/render-network.js'

const T0 = 1_800_000_000_000

const command = (name: string, start: number): CommandLog => ({
  command: name,
  args: [],
  result: undefined,
  startTime: T0 + start,
  timestamp: T0 + start + 20
})

/** A page-collector row: epoch `timestamp`, `performance.now()` start/end. */
const pageCall = (
  url: string,
  start: number,
  duration: number,
  extra: Partial<NetworkRequest> = {}
): NetworkRequest => ({
  id: `page-${url}-${start}`,
  url,
  method: 'GET',
  type: 'fetch',
  status: 200,
  timestamp: T0 + start,
  startTime: 500 + start,
  endTime: 500 + start + duration,
  ...extra
})

/** A driver (BiDi) row: `wallTime` set, start/end on another clock. */
const driverRow = (
  url: string,
  start: number,
  duration: number,
  extra: Partial<NetworkRequest> = {}
): NetworkRequest => ({
  id: `bidi-${url}-${start}`,
  url,
  method: 'GET',
  type: 'fetch',
  status: 200,
  timestamp: T0 + start,
  wallTime: T0 + start,
  startTime: 9000 + start,
  endTime: 9000 + start + duration,
  ...extra
})

const COMMANDS = [
  command('url', 0),
  command('click', 300),
  command('getText', 600)
]

describe('requestKey', () => {
  it('names a request by method and path, dropping origin and query', () => {
    expect(
      requestKey(driverRow('http://127.0.0.1:4567/api/user?_=1712', 0, 1))
    ).toBe('GET /api/user')
    expect(requestKey(pageCall('/api/user', 0, 1))).toBe('GET /api/user')
  })

  it('keys a Resource Timing row with an unknown method by path alone, apart from a known GET', () => {
    expect(requestKey(pageCall('/app.js', 0, 1, { method: '' }))).toBe(
      '/app.js'
    )
  })
})

describe('collapseDuplicateRows', () => {
  const kept = (rows: NetworkRequest[]) =>
    collapseDuplicateRows(rows).map((entry) => entry.request)

  it('drops the driver row of a fetch the page also recorded, keeping the body', () => {
    const page = pageCall('/api/user', 100, 50, { responseBody: '{}' })
    const bidi = driverRow('http://localhost/api/user', 102, 40)
    expect(kept([bidi, page])).toEqual([page])
  })

  it('gives the kept page row its twin’s host when the page listed it by path', () => {
    const page = pageCall('/api/user', 100, 50, { responseBody: '{}' })
    const bidi = driverRow('https://shop.test/api/user', 102, 40)
    expect(collapseDuplicateRows([bidi, page])).toEqual([
      { request: page, key: 'GET /api/user', host: 'shop.test' }
    ])
  })

  it('keeps a driver row with no page twin, and twins too far apart', () => {
    const bidi = driverRow('http://localhost/app.css', 100, 10)
    const far = driverRow('http://localhost/api/user', 5000, 10)
    const page = pageCall('/api/user', 100, 50)
    expect(kept([bidi, far, page])).toEqual([bidi, far, page])
  })

  it('pairs each page call with its own driver row when a URL repeats', () => {
    const first = pageCall('/api/poll', 100, 10)
    const second = pageCall('/api/poll', 400, 10)
    const rows = [
      driverRow('http://localhost/api/poll', 101, 10),
      driverRow('http://localhost/api/poll', 401, 10),
      first,
      second
    ]
    expect(kept(rows)).toEqual([first, second])
  })

  it('pairs a document-relative page URL with its absolute twin and takes the twin key', () => {
    const page = pageCall('api/user', 100, 50)
    const bidi = driverRow('http://localhost/account/api/user', 101, 40)
    expect(collapseDuplicateRows([bidi, page])).toEqual([
      { request: page, key: 'GET /account/api/user', host: 'localhost' }
    ])
  })

  it('keeps a failed driver row whose query differs from the nearby page call', () => {
    const failed = driverRow('http://localhost/api/poll?id=1', 100, 5, {
      status: 0,
      error: 'net::ERR_FAILED'
    })
    const twin = driverRow('http://localhost/api/poll?id=2', 102, 20)
    const page = pageCall('/api/poll?id=2', 101, 20)
    expect(kept([failed, twin, page])).toEqual([failed, page])
  })
})

describe('finishedBefore', () => {
  it('is the first command that started after the request finished', () => {
    expect(finishedBefore(pageCall('/a', 100, 50), COMMANDS)).toBe(1)
    expect(finishedBefore(pageCall('/a', 100, 400), COMMANDS)).toBe(2)
  })

  it('is the command count when the request outlived every command start', () => {
    expect(finishedBefore(pageCall('/a', 100, 900), COMMANDS)).toBe(3)
  })

  it('picks the next command by time when a late-flushed assert sits at the end of the list', () => {
    const flushed = [...COMMANDS, command('assert', 200)]
    expect(finishedBefore(pageCall('/a', 100, 50), flushed)).toBe(3)
  })

  it('is null for a request that never finished', () => {
    expect(
      finishedBefore(pageCall('/a', 100, 0, { endTime: undefined }), COMMANDS)
    ).toBeNull()
  })
})

describe('compareNetwork', () => {
  it('flags a response that finished before the click in one run and after it in the other', () => {
    const [user] = compareNetwork(
      { commands: COMMANDS, requests: [pageCall('/api/user', 50, 100)] },
      { commands: COMMANDS, requests: [pageCall('/api/user', 50, 400)] }
    )
    expect(user.key).toBe('GET /api/user')
    expect(user.differences).toEqual(['order'])
    expect(user.baseline?.finishedBefore).toBe(1)
    expect(user.latest?.finishedBefore).toBe(2)
  })

  it('reports nothing for a request that matches on both sides', () => {
    const [same] = compareNetwork(
      { commands: COMMANDS, requests: [pageCall('/a', 10, 20)] },
      { commands: COMMANDS, requests: [pageCall('/a', 15, 25)] }
    )
    expect(same.differences).toEqual([])
  })

  it('flags a different status and a different body', () => {
    const [row] = compareNetwork(
      {
        commands: COMMANDS,
        requests: [pageCall('/a', 10, 20, { status: 500, responseBody: 'x' })]
      },
      {
        commands: COMMANDS,
        requests: [pageCall('/a', 10, 20, { status: 200, responseBody: 'y' })]
      }
    )
    expect(row.differences).toEqual(['status', 'body'])
  })

  it('does not call a body different when one side kept none', () => {
    const [row] = compareNetwork(
      {
        commands: COMMANDS,
        requests: [pageCall('/a', 10, 20, { responseBody: 'x' })]
      },
      { commands: COMMANDS, requests: [driverRow('http://h/a', 10, 20)] }
    )
    expect(row.differences).toEqual([])
  })

  it('matches repeated calls by occurrence and flags the extra one', () => {
    const result = compareNetwork(
      {
        commands: COMMANDS,
        requests: [pageCall('/poll', 10, 10), pageCall('/poll', 320, 10)]
      },
      { commands: COMMANDS, requests: [pageCall('/poll', 12, 10)] }
    )
    expect(result.map((r) => [r.key, r.occurrence, r.differences])).toEqual([
      ['GET /poll', 0, []],
      ['GET /poll', 1, ['missing']]
    ])
    expect(result[1].latest).toBeUndefined()
  })

  it('orders comparisons by where they finished, never-finished last', () => {
    const result = compareNetwork(
      {
        commands: COMMANDS,
        requests: [
          pageCall('/hang', 0, 0, { endTime: undefined }),
          pageCall('/late', 400, 50),
          pageCall('/early', 10, 20)
        ]
      },
      { commands: COMMANDS, requests: [] }
    )
    expect(result.map((r) => r.key)).toEqual([
      'GET /early',
      'GET /late',
      'GET /hang'
    ])
  })
})

describe('positionLabel', () => {
  it('names the command a request finished before, 1-based like the rows', () => {
    expect(
      positionLabel(
        { request: pageCall('/a', 0, 1), finishedBefore: 1 },
        COMMANDS
      )
    ).toBe('before 2. click')
  })

  it('names the last command when the request outlived them all', () => {
    expect(
      positionLabel(
        { request: pageCall('/a', 0, 1), finishedBefore: 3 },
        COMMANDS
      )
    ).toBe('after 3. getText')
  })

  it('says when a request never finished', () => {
    expect(
      positionLabel(
        { request: pageCall('/a', 0, 1), finishedBefore: null },
        COMMANDS
      )
    ).toBe('never finished')
  })
})

describe('compareNetwork: where requests went and what the failure received', () => {
  const page = driverRow('https://randomuser.me/', 0, 50, {
    type: 'document',
    responseBody: '<html></html>'
  })
  const userApi = (password: string) =>
    driverRow('https://randomuser.me/api/?nat=us', 60, 40, {
      type: 'xhr',
      responseBody: JSON.stringify({ results: [{ login: { password } }] })
    })
  const ad = driverRow(
    'https://pagead2.googlesyndication.com/pagead/ads',
    70,
    30
  )

  it('names the host and files another site’s request as third-party', () => {
    const rows = compareNetwork(
      { commands: COMMANDS, requests: [page, userApi('playa'), ad] },
      { commands: COMMANDS, requests: [page, userApi('sunshine'), ad] }
    )
    const byKey = new Map(rows.map((row) => [row.key, row]))
    expect(byKey.get('GET /api/')).toMatchObject({
      host: 'randomuser.me',
      thirdParty: false
    })
    expect(byKey.get('GET /pagead/ads')).toMatchObject({
      host: 'pagead2.googlesyndication.com',
      thirdParty: true
    })
  })

  it('puts first the response that holds the value the baseline failed on', () => {
    const rows = compareNetwork(
      { commands: COMMANDS, requests: [page, ad, userApi('playa')] },
      { commands: COMMANDS, requests: [page, ad, userApi('playa')] },
      'playa'
    )
    expect(rows[0]).toMatchObject({
      key: 'GET /api/',
      carriesFailureValue: true
    })
    expect(rows[0].differences).toEqual([])
    expect(rows.slice(1).every((row) => !row.carriesFailureValue)).toBe(true)
  })

  it('takes the page’s site from the URL the test opened when no page load was recorded', () => {
    const rows = compareNetwork(
      {
        commands: [
          { ...command('url', 0), args: ['https://shop.example.co.uk/'] }
        ],
        requests: [
          driverRow('https://api.example.co.uk/cart', 10, 10),
          driverRow('https://cdn.other.co.uk/lib.js', 30, 10)
        ]
      },
      { commands: [], requests: [] }
    )
    const byHost = new Map(rows.map((row) => [row.host, row.thirdParty]))
    expect(byHost.get('api.example.co.uk')).toBe(false)
    expect(byHost.get('cdn.other.co.uk')).toBe(true)
  })
})

describe('collapseDuplicateRows and replayed requests', () => {
  it('keeps the replayed mark of the driver twin it drops', () => {
    const [row] = collapseDuplicateRows([
      pageCall('/api/user', 10, 20),
      driverRow('http://127.0.0.1:4567/api/user', 10, 20, { replayed: true })
    ])
    expect(row.request.replayed).toBe(true)
    expect(row.request.wallTime).toBeUndefined()
  })
})

describe('compareNetwork: the order fetch and XHR answers arrived in', () => {
  const api = (
    path: string,
    start: number,
    duration: number,
    extra: Partial<NetworkRequest> = {}
  ) => driverRow(`http://127.0.0.1:4570${path}`, start, duration, extra)
  const run = (...requests: NetworkRequest[]) => ({
    commands: COMMANDS,
    requests
  })

  it('marks the two requests whose answers swapped places, naming each other', () => {
    const rows = compareNetwork(
      run(api('/user', 10, 150), api('/settings', 12, 40)),
      run(api('/user', 10, 40), api('/settings', 12, 150))
    )
    const byKey = new Map(rows.map((row) => [row.key, row]))
    expect(byKey.get('GET /settings')).toMatchObject({
      differences: ['answerOrder'],
      answerOrder: {
        examples: [{ other: 'GET /user', firstInBaseline: true }],
        total: 1
      }
    })
    expect(byKey.get('GET /user')).toMatchObject({
      differences: ['answerOrder'],
      answerOrder: {
        examples: [{ other: 'GET /settings', firstInBaseline: false }],
        total: 1
      }
    })
  })

  it('marks nothing when the answers came in the same order, and still ranks each answer', () => {
    const rows = compareNetwork(
      run(api('/user', 10, 30), api('/settings', 12, 90)),
      run(api('/user', 10, 50), api('/settings', 12, 60))
    )
    expect(rows.every((row) => row.differences.length === 0)).toBe(true)
    const byKey = new Map(rows.map((row) => [row.key, row]))
    // A replay that kept the failed run's order still says what that order was.
    expect(byKey.get('GET /user')?.answerRank).toEqual({
      baseline: 1,
      latest: 1
    })
    expect(byKey.get('GET /settings')?.answerRank).toEqual({
      baseline: 2,
      latest: 2
    })
  })

  it('flags neither order nor answer order on rows a data-only replay answered, and ranks only live rows', () => {
    // The randomuser demo: live, /api answered last and after the click; replayed, /api and /rum at once.
    const baseline = run(
      api('/rum', 10, 20),
      api('/socket', 11, 40),
      api('/api/', 12, 400, { responseBody: '{"password":"joke"}' })
    )
    const replay = run(
      api('/api/', 12, 5, {
        replayed: true,
        responseBody: '{"password":"1016"}'
      }),
      api('/rum', 10, 8, { replayed: true }),
      api('/socket', 11, 40)
    )
    const live = new Map(
      compareNetwork(baseline, replay).map((row) => [row.key, row])
    )
    expect(live.get('GET /api/')?.differences).toEqual(
      expect.arrayContaining(['order', 'body', 'answerOrder'])
    )

    const rows = new Map(
      compareNetwork(baseline, replay, undefined, true).map((row) => [
        row.key,
        row
      ])
    )
    expect(rows.get('GET /api/')?.differences).toEqual(['body'])
    expect(rows.get('GET /api/')?.answerRank).toBeUndefined()
    expect(rows.get('GET /rum')?.differences).toEqual([])
    expect(rows.get('GET /socket')).toMatchObject({
      differences: [],
      answerRank: { baseline: 1, latest: 1 }
    })
  })

  it('leaves out requests page code does not await, such as a script', () => {
    const script = (start: number, duration: number) =>
      driverRow('http://127.0.0.1:4570/app.js', start, duration, {
        type: 'script'
      })
    const rows = compareNetwork(
      run(script(0, 100), api('/user', 10, 30)),
      run(script(0, 10), api('/user', 10, 30))
    )
    expect(rows.every((row) => row.differences.length === 0)).toBe(true)
  })

  it('counts a tie as no change', () => {
    const rows = compareNetwork(
      run(api('/user', 10, 50), api('/settings', 20, 40)),
      run(api('/user', 10, 50), api('/settings', 20, 50))
    )
    expect(rows.every((row) => row.differences.length === 0)).toBe(true)
  })

  it('orders a page row against a driver row of the same run on one clock', () => {
    const page = (path: string, start: number, duration: number) =>
      pageCall(`http://127.0.0.1:4570${path}`, start, duration)
    const rows = compareNetwork(
      run(page('/user', 10, 150), api('/settings', 12, 40)),
      run(page('/user', 10, 40), api('/settings', 12, 150))
    )
    expect(
      rows.find((row) => row.key === 'GET /settings')?.answerOrder
    ).toEqual({
      examples: [{ other: 'GET /user', firstInBaseline: true }],
      total: 1
    })
  })

  it('names a repeated call by its call number', () => {
    const rows = compareNetwork(
      run(api('/poll', 0, 10), api('/poll', 20, 200), api('/user', 30, 40)),
      run(api('/poll', 0, 10), api('/poll', 20, 5), api('/user', 30, 40))
    )
    expect(rows.find((row) => row.key === 'GET /user')?.answerOrder).toEqual({
      examples: [{ other: 'GET /poll (call 2)', firstInBaseline: true }],
      total: 1
    })
  })

  it('leaves out a failed request and another site', () => {
    const failed = (start: number, duration: number) =>
      driverRow('http://127.0.0.1:4570/aborted', start, duration, {
        error: 'net::ERR_ABORTED'
      })
    const tracker = (start: number, duration: number) =>
      driverRow('https://tracker.example.net/collect', start, duration)
    const page = driverRow('http://127.0.0.1:4570/', 0, 5, { type: 'document' })
    const rows = compareNetwork(
      run(page, api('/user', 10, 40), failed(12, 100), tracker(14, 100)),
      run(page, api('/user', 10, 200), failed(12, 10), tracker(14, 10))
    )
    expect(rows.some((row) => row.differences.includes('answerOrder'))).toBe(
      false
    )
  })

  it('keeps the order of two answers in one millisecond on their shared clock', () => {
    // A failed run and its replayed rerun, as recorded: the replay answered /user 0.36 ms before /settings, both stamped
    // with the same whole-millisecond epoch start.
    const row = (path: string, wall: number, start: number, end: number) =>
      driverRow(`http://127.0.0.1:4570${path}`, 0, 0, {
        timestamp: wall,
        wallTime: wall,
        startTime: start,
        endTime: end
      })
    const rows = compareNetwork(
      run(
        row('/settings', 1796887814256, 2022.829083, 2095.9245),
        row('/user', 1796887814256, 2022.764125, 2212.665708)
      ),
      run(
        row('/settings', 1796887820631, 1194.663875, 1265.360458),
        row('/user', 1796887820631, 1194.178458, 1264.999708)
      )
    )
    expect(rows.find((r) => r.key === 'GET /settings')?.answerOrder).toEqual({
      examples: [{ other: 'GET /user', firstInBaseline: true }],
      total: 1
    })
  })
  it('orders driver rows on their shared clock when one coarse wallTime stamps both', () => {
    // A second recorded pair: /user and /settings carry one wallTime though they started 4 ms apart; the replay
    // answered /user 0.99 ms before /settings.
    const row = (path: string, wall: number, start: number, end: number) =>
      driverRow(`http://127.0.0.1:4570${path}`, 0, 0, {
        timestamp: wall,
        wallTime: wall,
        startTime: start,
        endTime: end
      })
    const rows = compareNetwork(
      run(
        row('/settings', 1796890821849, 2344.843083, 2437.357333),
        row('/user', 1796890821849, 2340.893458, 2608.507041)
      ),
      run(
        row('/settings', 1796890849837, 2421.860042, 2479.9985),
        row('/user', 1796890849837, 2419.074417, 2479.010917)
      )
    )
    expect(rows.find((r) => r.key === 'GET /user')?.answerOrder).toEqual({
      examples: [{ other: 'GET /settings', firstInBaseline: false }],
      total: 1
    })
    expect(rows.find((r) => r.key === 'GET /user')?.answerRank).toEqual({
      baseline: 2,
      latest: 1
    })
    expect(rows.find((r) => r.key === 'GET /settings')?.answerRank).toEqual({
      baseline: 1,
      latest: 2
    })
  })
})
