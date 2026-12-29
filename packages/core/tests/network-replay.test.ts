import { describe, it, expect, vi } from 'vitest'
import {
  replayGuardPreload,
  REUSE_ENV,
  type ReplayResponse
} from '@wdio/devtools-shared'

import {
  addInterceptParams,
  armNetworkReplay,
  blockedRequestOf,
  provideResponseParams,
  NetworkReplaySession,
  takeReplayReport,
  ReplayResponder,
  type BlockedRequest,
  type InterceptTransport
} from '../src/network-replay.js'
import { ReplayedRequests } from '../src/replayed-requests.js'
import { OrderedReplay } from '../src/ordered-replay.js'
import { fetchReplayRecording } from '../src/replay-recording.js'
import { seleniumInterceptTransport } from '../src/network-replay-selenium.js'

const URL_USER = 'https://site.test/api/user'
const URL_POLL = 'https://site.test/socket.io/?t=1'
const response = (
  occurrence: number,
  body: string,
  extra: Partial<ReplayResponse> = {}
): ReplayResponse => ({
  method: 'GET',
  url: URL_USER,
  occurrence,
  status: 200,
  headers: { 'content-type': 'application/json' },
  body,
  ...extra
})

function fakeTransport(intercept = 'icpt-1') {
  let listener: ((blocked: BlockedRequest) => void) | undefined
  const transport = {
    addIntercept: vi.fn(async (_params: unknown): Promise<string> => intercept),
    onBlockedRequest: vi.fn((cb: (blocked: BlockedRequest) => void) => {
      listener = cb
    }),
    removeIntercept: vi.fn(async () => undefined),
    provideResponse: vi.fn(async () => undefined),
    continueRequest: vi.fn(async () => undefined),
    failRequest: vi.fn(async () => undefined)
  } satisfies InterceptTransport
  const block = (
    request: string,
    url = URL_USER,
    intercepts = [intercept],
    navigation?: true
  ) =>
    listener?.({
      request,
      method: 'GET',
      url,
      intercepts,
      rowId: request,
      ...(navigation ? { navigation } : {})
    })
  return { transport, block }
}

const log = vi.fn()

describe('provideResponseParams / blockedRequestOf', () => {
  it('maps a recorded response onto network.provideResponse', () => {
    expect(
      provideResponseParams('r1', response(0, '{}', { statusText: 'OK' }))
    ).toEqual({
      request: 'r1',
      statusCode: 200,
      reasonPhrase: 'OK',
      headers: [
        {
          name: 'content-type',
          value: { type: 'string', value: 'application/json' }
        }
      ],
      body: { type: 'string', value: '{}' }
    })
  })

  it('reads a held request off a beforeRequestSent event, and nothing off one no intercept holds', () => {
    const request = { request: 'r1', method: 'POST', url: URL_USER }
    expect(
      blockedRequestOf({ isBlocked: true, intercepts: ['i'], request })
    ).toEqual({
      request: 'r1',
      method: 'POST',
      url: URL_USER,
      intercepts: ['i'],
      rowId: 'r1'
    })
    expect(
      blockedRequestOf({ isBlocked: true, redirectCount: 2, request })?.rowId
    ).toBe('r1#2')
    expect(blockedRequestOf({ isBlocked: false, request })).toBeUndefined()
    expect(blockedRequestOf(undefined)).toBeUndefined()
  })
})

describe('addInterceptParams', () => {
  it('escapes the characters a BiDi string pattern would refuse or unescape', () => {
    expect(
      addInterceptParams([
        'https://api.test/items?fields=(id,name)&q=*',
        'https://a.test/x{1}\\y'
      ])
    ).toEqual({
      phases: ['beforeRequestSent'],
      urlPatterns: [
        {
          type: 'string',
          pattern: 'https://api.test/items?fields=\\(id,name\\)&q=\\*'
        },
        { type: 'string', pattern: 'https://a.test/x\\{1\\}\\\\y' }
      ]
    })
  })
})

describe('addInterceptParams by path', () => {
  it('holds a URL by its path, any query, and a page load whole', () => {
    expect(
      addInterceptParams(
        [
          'https://api.test/poll?t=1',
          'https://api.test/poll?t=2',
          'http://127.0.0.1:4570/user',
          'https://api.test/'
        ],
        (url) => url === 'https://api.test/'
      )
    ).toEqual({
      phases: ['beforeRequestSent'],
      urlPatterns: [
        {
          type: 'pattern',
          protocol: 'https',
          hostname: 'api.test',
          pathname: '/poll'
        },
        {
          type: 'pattern',
          protocol: 'http',
          hostname: '127.0.0.1',
          port: '4570',
          pathname: '/user'
        },
        { type: 'string', pattern: 'https://api.test/' }
      ]
    })
  })
})

describe('ReplayResponder', () => {
  it('lists each recorded URL once', () => {
    expect(
      new ReplayResponder([response(0, 'a'), response(1, 'b')]).urls()
    ).toEqual([URL_USER])
  })
})

describe('fetchReplayRecording', () => {
  const env = {
    [REUSE_ENV.REPLAY_FROM]: 'spec::test',
    [REUSE_ENV.HOST]: 'localhost',
    [REUSE_ENV.PORT]: '3000'
  }

  it('asks nothing outside a replayed rerun', async () => {
    const fetchImpl = vi.fn()
    expect(await fetchReplayRecording(log, {}, fetchImpl)).toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reads the preserved test’s responses from the backend that spawned the rerun', async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ testUid: 'spec::test', responses: [response(0, 'a')] })
    )
    expect(await fetchReplayRecording(log, env, fetchImpl)).toEqual({
      responses: [response(0, 'a')]
    })
    expect(fetchImpl).toHaveBeenCalledWith(
      'http://localhost:3000/api/baseline/spec%3A%3Atest/responses',
      { signal: expect.any(AbortSignal) }
    )
  })

  it('carries the order to release them in when the run recorded one', async () => {
    const order = {
      events: [
        {
          doc: 1,
          seq: 1,
          t: 5,
          kind: 'answer' as const,
          method: 'GET',
          url: URL_USER,
          call: 0
        }
      ],
      commands: [{ command: 'getText', pageSeq: { doc: 1, seq: 1 } }]
    }
    const withOrder = vi.fn(async () =>
      Response.json({ testUid: 'spec::test', responses: [], order })
    )
    expect((await fetchReplayRecording(log, env, withOrder))?.order).toEqual(
      order
    )
    const emptyOrder = vi.fn(async () =>
      Response.json({
        testUid: 'spec::test',
        responses: [],
        order: { events: order.events, commands: [] }
      })
    )
    expect(
      (await fetchReplayRecording(log, env, emptyOrder))?.order
    ).toBeUndefined()
  })

  it('lets the run reach the server when the backend has nothing, answers garbage or cannot be reached', async () => {
    const missing = vi.fn(async () => new Response('{}', { status: 404 }))
    const garbage = vi.fn(async () => Response.json({ responses: 'nope' }))
    expect(await fetchReplayRecording(log, env, garbage)).toBeUndefined()
    const down = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    expect(await fetchReplayRecording(log, env, missing)).toBeUndefined()
    expect(await fetchReplayRecording(log, env, down)).toBeUndefined()
  })
})

describe('armNetworkReplay', () => {
  it('in an ordered replay, never holds a navigation, nor intercepts a page-load URL a ChromeDriver session leaves alone', async () => {
    const { transport } = fakeTransport()
    let listener: ((blocked: BlockedRequest) => void) | undefined
    transport.onBlockedRequest.mockImplementation((cb) => {
      listener = cb
    })
    const page = 'https://site.test/'
    const responder = new ReplayResponder([
      response(0, '<p>', { url: page, pageLoad: true })
    ])
    responder.startTest()
    const ordered = new OrderedReplay(
      {
        events: [
          {
            doc: 1,
            seq: 1,
            t: 5,
            kind: 'answer',
            method: 'GET',
            url: page,
            call: 0
          },
          {
            doc: 1,
            seq: 2,
            t: 6,
            kind: 'answer',
            method: 'GET',
            url: URL_USER,
            call: 0
          }
        ],
        commands: [{ command: 'getText', pageSeq: { doc: 1, seq: 2 } }]
      },
      log
    )
    await armNetworkReplay(transport, responder, log, false, undefined, ordered)
    expect(transport.addIntercept).toHaveBeenCalledWith(
      addInterceptParams([URL_USER], () => false)
    )
    listener?.({
      request: 'nav',
      method: 'GET',
      url: URL_USER,
      intercepts: ['icpt-1'],
      rowId: 'nav',
      navigation: true
    })
    expect(transport.continueRequest).toHaveBeenCalledWith('nav')
  })

  it('keys a request without its fragment in both the hold and the responder, so the held request is the one answered', async () => {
    const { transport, block } = fakeTransport()
    const responder = new ReplayResponder([
      response(0, 'ada', { url: `${URL_USER}#top` })
    ])
    responder.startTest()
    const ordered = new OrderedReplay(
      {
        events: [
          {
            doc: 1,
            seq: 1,
            t: 5,
            kind: 'answer',
            method: 'GET',
            url: `${URL_USER}#profile`,
            call: 0
          }
        ],
        commands: [{ command: 'getText', pageSeq: { doc: 1, seq: 1 } }]
      },
      log
    )
    await ordered.armPage({
      step: async () => ({ seen: true, settled: true, doc: 7 }),
      addPreloadScript: async () => 'p',
      removePreloadScript: async () => undefined
    })
    await armNetworkReplay(transport, responder, log, true, undefined, ordered)
    expect(transport.addIntercept).toHaveBeenCalledWith(
      addInterceptParams([URL_USER], () => false)
    )
    block('r-user')
    expect(transport.provideResponse).not.toHaveBeenCalled()
    await ordered.beforeCommand('getText')
    expect(transport.provideResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        request: 'r-user',
        body: { type: 'string', value: 'ada' }
      })
    )
  })

  it('holds a request whose query changed as the recorded call it stands for, telling the scheduler what it asked for', async () => {
    const { transport, block } = fakeTransport()
    const recorded = `${URL_USER}?t=old`
    const responder = new ReplayResponder([
      response(0, 'ada', { url: recorded })
    ])
    responder.startTest()
    const ordered = new OrderedReplay(
      {
        events: [
          {
            doc: 1,
            seq: 1,
            t: 5,
            kind: 'answer',
            method: 'GET',
            url: recorded,
            call: 0
          }
        ],
        commands: [{ command: 'getText', pageSeq: { doc: 1, seq: 1 } }]
      },
      log
    )
    await ordered.armPage({
      step: async () => ({ seen: true, settled: true, doc: 7 }),
      addPreloadScript: async () => 'p',
      removePreloadScript: async () => undefined
    })
    const hold = vi.spyOn(ordered, 'hold')
    await armNetworkReplay(transport, responder, log, true, undefined, ordered)
    block('r-user', `${URL_USER}?t=new`)
    expect(hold).toHaveBeenCalledWith(
      expect.objectContaining({ url: recorded, requested: `${URL_USER}?t=new` })
    )
    await ordered.beforeCommand('getText')
    expect(transport.provideResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        request: 'r-user',
        body: { type: 'string', value: 'ada' }
      })
    )
  })

  it('in an ordered replay, holds a request the recording answered in order until its turn', async () => {
    const { transport, block } = fakeTransport()
    const responder = new ReplayResponder([
      response(0, 'ada'),
      response(0, 'page', { url: 'https://site.test/' })
    ])
    responder.startTest()
    const ordered = new OrderedReplay(
      {
        events: [
          {
            doc: 1,
            seq: 1,
            t: 5,
            kind: 'answer',
            method: 'GET',
            url: URL_USER,
            call: 0
          }
        ],
        commands: [{ command: 'getText', pageSeq: { doc: 1, seq: 1 } }]
      },
      log
    )
    await ordered.armPage({
      step: async () => ({ seen: true, settled: true, doc: 7 }),
      addPreloadScript: async () => 'p',
      removePreloadScript: async () => undefined
    })
    await armNetworkReplay(transport, responder, log, true, undefined, ordered)
    block('r-page', 'https://site.test/')
    block('r-user')
    expect(transport.provideResponse).toHaveBeenCalledTimes(1)
    expect(transport.provideResponse).toHaveBeenCalledWith(
      expect.objectContaining({ request: 'r-page' })
    )
    await ordered.beforeCommand('getText')
    expect(transport.provideResponse).toHaveBeenCalledTimes(2)
    expect(transport.provideResponse).toHaveBeenLastCalledWith(
      expect.objectContaining({
        request: 'r-user',
        body: { type: 'string', value: 'ada' }
      })
    )
  })

  it('intercepts the recorded URLs and answers each held call from the recording, then fails a call it does not have', async () => {
    const { transport, block } = fakeTransport()
    const responder = new ReplayResponder([response(0, 'first')])
    responder.startTest()
    const blocked: string[] = []
    expect(
      await armNetworkReplay(
        transport,
        responder,
        log,
        true,
        undefined,
        undefined,
        (request) => blocked.push(request)
      )
    ).toBe(true)
    expect(transport.addIntercept).toHaveBeenCalledWith(
      addInterceptParams([URL_USER], () => false)
    )

    block('r1')
    block('r2')

    expect(transport.provideResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        request: 'r1',
        body: { type: 'string', value: 'first' }
      })
    )
    expect(transport.failRequest).toHaveBeenCalledWith('r2')
    expect(transport.continueRequest).not.toHaveBeenCalled()
    expect(blocked).toEqual([`GET ${URL_USER}`])
  })

  it('leaves a call the recorded run never got an answer to open through the test, then fails it when released', async () => {
    const { transport, block } = fakeTransport()
    const responder = new ReplayResponder(
      [],
      [{ method: 'GET', url: URL_USER, call: true, unanswered: true }]
    )
    responder.startTest()
    const open: (() => Promise<void>)[] = []
    await armNetworkReplay(
      transport,
      responder,
      log,
      true,
      undefined,
      undefined,
      undefined,
      (release) => open.push(release)
    )
    block('r1')
    expect(transport.provideResponse).not.toHaveBeenCalled()
    expect(transport.continueRequest).not.toHaveBeenCalled()
    expect(transport.failRequest).not.toHaveBeenCalled()
    expect(responder.takeCounts()).toEqual({ served: 0, unserved: [] })
    await Promise.all(open.map((release) => release()))
    expect(transport.failRequest).toHaveBeenCalledWith('r1')
  })

  it('in an ordered replay, keeps a call left open out of the turns, so releasing what is held does not answer it', async () => {
    const { transport, block } = fakeTransport()
    const responder = new ReplayResponder(
      [response(0, 'ada')],
      [
        { method: 'GET', url: URL_USER, call: true },
        { method: 'GET', url: URL_POLL, call: true, unanswered: true }
      ]
    )
    responder.startTest()
    const ordered = new OrderedReplay(
      {
        events: [
          {
            doc: 1,
            seq: 1,
            t: 1,
            kind: 'answer',
            method: 'GET',
            url: URL_USER,
            call: 0
          }
        ],
        commands: [{ command: 'getText', pageSeq: { doc: 1, seq: 1 } }]
      },
      log
    )
    await ordered.armPage({
      step: async () => ({ seen: true, settled: true, doc: 7 }),
      addPreloadScript: async () => 'p',
      removePreloadScript: async () => undefined
    })
    const open: (() => Promise<void>)[] = []
    await armNetworkReplay(
      transport,
      responder,
      log,
      true,
      undefined,
      ordered,
      undefined,
      (release) => open.push(release)
    )
    block('r-poll', URL_POLL)
    await ordered.releaseHeld()
    expect(transport.provideResponse).not.toHaveBeenCalled()
    expect(transport.continueRequest).not.toHaveBeenCalled()
    expect(open).toHaveLength(1)
  })

  it('answers a request whose query changes each run with the recorded call to its path', async () => {
    const { transport, block } = fakeTransport()
    const responder = new ReplayResponder([
      response(0, 'poll', { url: `${URL_USER}?sid=old&t=1` })
    ])
    responder.startTest()
    await armNetworkReplay(transport, responder, log)
    block('r1', `${URL_USER}?sid=new&t=2`)
    expect(transport.provideResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        request: 'r1',
        body: { type: 'string', value: 'poll' }
      })
    )
  })

  it("never holds a page load's URL over BiDi where it could not be answered", async () => {
    const { transport } = fakeTransport()
    const page = response(0, '<h1>Login</h1>', {
      url: 'https://site.test/login',
      pageLoad: true
    })
    const responder = new ReplayResponder([page, response(0, 'user')])
    expect(await armNetworkReplay(transport, responder, log, false)).toBe(true)
    expect(transport.addIntercept).toHaveBeenCalledWith(
      addInterceptParams([URL_USER], () => false)
    )
  })

  it('fails a call that failed in the recorded run, and counts it as followed', async () => {
    const { transport, block } = fakeTransport()
    const responder = new ReplayResponder(
      [],
      [{ method: 'GET', url: URL_USER, call: true, failed: true }]
    )
    responder.startTest()
    await armNetworkReplay(transport, responder, log)
    block('r1')
    expect(transport.failRequest).toHaveBeenCalledWith('r1')
    expect(responder.takeCounts()).toEqual({ served: 1, unserved: [] })
  })

  it('arms nothing when every recorded response is a page load it may not hold', async () => {
    const { transport } = fakeTransport()
    const responder = new ReplayResponder([
      response(0, '<h1>Login</h1>', { pageLoad: true })
    ])
    expect(await armNetworkReplay(transport, responder, log, false)).toBe(false)
    expect(transport.addIntercept).not.toHaveBeenCalled()
  })

  it('sends a recorded redirect to the server over BiDi, where Firefox follows none a replay answers with', async () => {
    const { transport, block } = fakeTransport('i1')
    const responder = new ReplayResponder([
      response(0, '', {
        status: 303,
        headers: { Location: '/login' },
        pageLoad: true
      }),
      response(1, '', { status: 303, headers: { Location: '/login' } })
    ])
    responder.startTest()
    await armNetworkReplay(transport, responder, log)
    block('call')
    expect(transport.provideResponse).toHaveBeenCalledOnce()
    transport.provideResponse.mockClear()
    block('r1', URL_USER, ['i1'], true)
    expect(transport.provideResponse).not.toHaveBeenCalled()
    expect(transport.continueRequest).toHaveBeenCalledWith('r1')
    expect(responder.takeCounts()).toEqual({
      served: 1,
      unserved: [`GET ${URL_USER} (this browser follows no recorded redirect)`]
    })
  })

  it('lets a request through when the browser refuses its recorded response', async () => {
    const { transport, block } = fakeTransport()
    transport.provideResponse.mockRejectedValueOnce(
      new Error('invalid argument')
    )
    const responder = new ReplayResponder([response(0, 'a')])
    responder.startTest()
    await armNetworkReplay(transport, responder, log)
    block('r1')
    await vi.waitFor(() =>
      expect(transport.continueRequest).toHaveBeenCalledWith('r1')
    )
  })

  it('answers a request held before the intercept id came back', async () => {
    const { transport, block } = fakeTransport()
    let resolveIntercept: (id: string) => void = () => {}
    transport.addIntercept.mockReturnValueOnce(
      new Promise<string>((resolve) => (resolveIntercept = resolve))
    )
    const responder = new ReplayResponder([response(0, 'a')])
    responder.startTest()
    const armed = armNetworkReplay(transport, responder, log)
    block('early')
    expect(transport.provideResponse).not.toHaveBeenCalled()
    resolveIntercept('icpt-1')
    expect(await armed).toBe(true)
    expect(transport.provideResponse).toHaveBeenCalledWith(
      expect.objectContaining({ request: 'early' })
    )
  })

  it('leaves a request another intercept holds to its owner', async () => {
    const { transport, block } = fakeTransport()
    const responder = new ReplayResponder([response(0, 'a')])
    responder.startTest()
    await armNetworkReplay(transport, responder, log)
    block('r1', URL_USER, ['someone-elses'])
    expect(transport.provideResponse).not.toHaveBeenCalled()
    expect(transport.continueRequest).not.toHaveBeenCalled()
  })

  it('notes each hop it answers from the recording before sending the answer, and none it lets through', async () => {
    const { transport, block } = fakeTransport()
    const replayed = new ReplayedRequests()
    const row = (id: string) => ({
      id,
      url: URL_USER,
      method: 'GET',
      timestamp: 0,
      startTime: 0,
      type: 'fetch' as const
    })
    let markedWhenSent: unknown
    transport.provideResponse.mockImplementationOnce(async () => {
      markedWhenSent = replayed.mark('r1', row('r1')).replayed
    })
    const responder = new ReplayResponder([response(0, 'a')])
    responder.startTest()
    await armNetworkReplay(transport, responder, log, true, replayed)
    block('r1')
    block('r2')
    expect(markedWhenSent).toBe(true)
    expect(replayed.mark('r1', row('r1'))).toEqual({
      ...row('r1'),
      replayed: true
    })
    expect(replayed.mark('r2', row('r2'))).toEqual(row('r2'))
  })

  it('forgets a hop whose recorded response the browser refused, since it then reaches the server', async () => {
    const { transport, block } = fakeTransport()
    transport.provideResponse.mockRejectedValueOnce(
      new Error('invalid argument')
    )
    const replayed = new ReplayedRequests()
    const responder = new ReplayResponder([response(0, 'a')])
    responder.startTest()
    await armNetworkReplay(transport, responder, log, true, replayed)
    block('r1')
    await vi.waitFor(() =>
      expect(transport.continueRequest).toHaveBeenCalledWith('r1')
    )
    const row = {
      id: 'r1',
      url: URL_USER,
      method: 'GET',
      timestamp: 0,
      startTime: 0,
      type: 'fetch' as const
    }
    expect(replayed.mark('r1', row).replayed).toBeUndefined()
  })

  it("starts a re-armed session's record afresh, since a reloaded session numbers its requests again", async () => {
    const replayed = new ReplayedRequests()
    replayed.answering('1')
    const responder = new ReplayResponder([response(0, 'a')])
    await armNetworkReplay(
      fakeTransport().transport,
      responder,
      log,
      true,
      replayed
    )
    const row = {
      id: '1',
      url: URL_USER,
      method: 'GET',
      timestamp: 0,
      startTime: 0,
      type: 'fetch' as const
    }
    expect(replayed.mark('1', row).replayed).toBeUndefined()
  })

  it('intercepts nothing when the recording has no responses, or the intercept is refused', async () => {
    const { transport } = fakeTransport()
    expect(
      await armNetworkReplay(transport, new ReplayResponder([]), log)
    ).toBe(false)
    expect(transport.addIntercept).not.toHaveBeenCalled()
    transport.addIntercept.mockRejectedValueOnce(new Error('unsupported'))
    expect(
      await armNetworkReplay(
        transport,
        new ReplayResponder([response(0, 'a')]),
        log
      )
    ).toBe(false)
  })
})

describe('NetworkReplaySession', () => {
  const env = {
    [REUSE_ENV.REPLAY_FROM]: 'spec::test',
    [REUSE_ENV.HOST]: 'localhost',
    [REUSE_ENV.PORT]: '3000'
  }
  const recording = {
    testUid: 'spec::test',
    responses: [response(0, 'first'), response(1, 'second')]
  }
  const served = Response.json(recording)

  it('does nothing outside a replayed rerun, never asking for a transport', async () => {
    vi.stubEnv(REUSE_ENV.REPLAY_FROM, '')
    const transportOf = vi.fn()
    expect(
      await new NetworkReplaySession().start(transportOf, log)
    ).toBeUndefined()
    expect(transportOf).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })

  it('readies the page for an ordered replay only when the recording has an order, and stops it at the end', async () => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value)
    }
    const order = {
      events: [{ doc: 1, seq: 1, t: 5, kind: 'timer' as const, made: 0 }],
      commands: [{ command: 'click', pageSeq: { doc: 1, seq: 1 } }]
    }
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ ...recording, order }))
    const page = {
      step: vi.fn(async () => ({ seen: true, settled: true, doc: 9 })),
      addPreloadScript: vi.fn(async () => 'p1'),
      removePreloadScript: vi.fn(async () => undefined)
    }
    try {
      const session = new NetworkReplaySession()
      const ordered = await session.preparePages(page, log)
      expect(ordered).toBeDefined()
      expect(session.ordered).toBe(ordered)
      await session.stop(log)
      expect(page.removePreloadScript).toHaveBeenCalledWith('p1')

      fetchSpy.mockResolvedValue(Response.json(recording))
      const unordered = new NetworkReplaySession()
      expect(await unordered.preparePages(page, log)).toBeUndefined()
      expect(unordered.ordered).toBeUndefined()

      fetchSpy.mockResolvedValue(Response.json({ ...recording, order }))
      const refused = new NetworkReplaySession()
      page.addPreloadScript
        .mockRejectedValueOnce(new Error('no BiDi'))
        .mockRejectedValueOnce(new Error('no BiDi'))
      expect(await refused.preparePages(page, log)).toBeUndefined()
      expect(refused.ordered).toBeUndefined()
    } finally {
      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('tells the page which requests the recording made, and notes and reports what the replay blocked', async () => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value)
    }
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        ...recording,
        requests: [
          { method: 'POST', url: 'https://site.test/login', beforeTest: true },
          { method: 'GET', url: `${URL_USER}?t=1` }
        ]
      })
    )
    const page = {
      step: vi.fn(async () => ({ seen: true, settled: true, doc: 9 })),
      addPreloadScript: vi.fn(async () => 'guard-1'),
      removePreloadScript: vi.fn(async () => undefined)
    }
    try {
      const session = new NetworkReplaySession()
      expect(await session.preparePages(page, log)).toBeUndefined()
      expect(page.addPreloadScript).toHaveBeenCalledWith(
        replayGuardPreload({
          paths: ['POST https://site.test/login', `GET ${URL_USER}`]
        })
      )
      session.noteBlocked(['GET https://site.test/extra', 42])
      expect(session.blocked).toEqual(['GET https://site.test/extra'])
      log.mockClear()
      await session.stop(log)
      expect(page.removePreloadScript).toHaveBeenCalledWith('guard-1')
      expect(log).toHaveBeenCalledWith(
        'info',
        'replay: blocked 1 request(s) the recording does not have: GET https://site.test/extra'
      )
    } finally {
      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('counts every session on one responder, so a test’s new driver continues the suite’s count', async () => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value)
    }
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(served)
    const session = new NetworkReplaySession()
    const first = fakeTransport('i1')
    const second = fakeTransport('i2')

    const a = await session.start(async () => first.transport, log, true)
    first.block('r1')
    const b = await session.start(async () => second.transport, log)
    second.block('r2', URL_USER, ['i2'])

    expect(b).toBe(a)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(first.transport.provideResponse).toHaveBeenCalledWith(
      expect.objectContaining({ body: { type: 'string', value: 'first' } })
    )
    expect(second.transport.provideResponse).toHaveBeenCalledWith(
      expect.objectContaining({ body: { type: 'string', value: 'second' } })
    )
    fetchSpy.mockRestore()
    vi.unstubAllEnvs()
  })

  it("reports each test's served calls, and the ordered replay's part, then starts the next report afresh", async () => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value)
    }
    const order = {
      events: [{ doc: 1, seq: 1, t: 5, kind: 'timer' as const, made: 0 }],
      commands: [{ command: 'click', pageSeq: { doc: 1, seq: 1 } }]
    }
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        ...recording,
        order,
        // A third call the recording made but kept no body for: it reaches the server.
        requests: [0, 1, 2].map(() => ({
          method: 'GET',
          url: URL_USER,
          call: true
        }))
      })
    )
    const page = {
      step: vi.fn(async () => ({ seen: true, settled: true, doc: 9 })),
      addPreloadScript: vi.fn(async () => 'p1'),
      removePreloadScript: vi.fn(async () => undefined)
    }
    try {
      const session = new NetworkReplaySession()
      expect(await session.takeReport()).toBeUndefined()
      await session.preparePages(page, log)
      const responder = await session.start(async () => undefined, log, true)
      responder?.match('GET', URL_USER)
      responder?.match('GET', URL_USER)
      responder?.match('GET', URL_USER)
      session.noteBlocked(['GET https://site.test/extra'])
      expect(await session.takeReport()).toEqual({
        served: 2,
        unserved: [`GET ${URL_USER}`],
        // This session was given no transport to intercept on.
        notIntercepted: 'the browser session offers no WebDriver BiDi',
        ordered: { released: 0, skipped: [], unreached: [], checked: false },
        blocked: ['GET https://site.test/extra']
      })
      expect(await session.takeReport()).toEqual({
        served: 0,
        unserved: [],
        notIntercepted: 'the browser session offers no WebDriver BiDi',
        ordered: { released: 0, skipped: [], unreached: [], checked: false }
      })
    } finally {
      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('reports a session that could not intercept, and a recorded response the browser refused, as reaching the server', async () => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value)
    }
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json(recording))
    try {
      const noBidi = new NetworkReplaySession()
      await noBidi.start(async () => undefined, log, true)
      expect(await noBidi.takeReport()).toEqual({
        served: 0,
        unserved: [],
        notIntercepted: 'the browser session offers no WebDriver BiDi'
      })

      const refusing = new NetworkReplaySession()
      const browser = fakeTransport('i1')
      vi.mocked(browser.transport.provideResponse).mockRejectedValue(
        new Error('invalid argument')
      )
      await refusing.start(async () => browser.transport, log, true)
      browser.block('r1')
      await vi.waitFor(() =>
        expect(browser.transport.continueRequest).toHaveBeenCalled()
      )
      expect(await refusing.takeReport()).toEqual({
        served: 0,
        unserved: [
          `GET ${URL_USER} (the browser refused its recorded response)`
        ]
      })
    } finally {
      fetchSpy.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  // A kept browser session outlives the worker, and its next run would find its requests held with nothing to answer them.
  it('removes every intercept it added when stopped, on each session it armed', async () => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value)
    }
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json(recording))
    const session = new NetworkReplaySession()
    const first = fakeTransport('i1')
    const second = fakeTransport('i2')
    await session.start(async () => first.transport, log)
    await session.start(async () => second.transport, log)

    await session.stop(log)

    expect(first.transport.removeIntercept).toHaveBeenCalledWith('i1')
    expect(second.transport.removeIntercept).toHaveBeenCalledWith('i2')
    await session.stop(log)
    expect(first.transport.removeIntercept).toHaveBeenCalledTimes(1)
    fetchSpy.mockRestore()
    vi.unstubAllEnvs()
  })

  it('stops without throwing when a session has already gone', async () => {
    for (const [name, value] of Object.entries(env)) {
      vi.stubEnv(name, value)
    }
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json(recording))
    const session = new NetworkReplaySession()
    const gone = fakeTransport('i1')
    gone.transport.removeIntercept.mockRejectedValue(
      new Error('no such session')
    )
    await session.start(async () => gone.transport, log)

    await expect(session.stop(log)).resolves.toBeUndefined()
    fetchSpy.mockRestore()
    vi.unstubAllEnvs()
  })

  it('has nothing to remove outside a replayed rerun', async () => {
    vi.stubEnv(REUSE_ENV.REPLAY_FROM, '')
    await expect(new NetworkReplaySession().stop(log)).resolves.toBeUndefined()
    vi.unstubAllEnvs()
  })
})

describe('takeReplayReport', () => {
  it('reports nothing outside a replayed rerun', async () => {
    expect(await takeReplayReport()).toBeUndefined()
  })
})

describe('an intercept that lands after the ceiling', () => {
  it('is removed, and the request it already holds is let through', async () => {
    vi.useFakeTimers()
    const { transport, block } = fakeTransport()
    let land: (id: string) => void = () => {}
    transport.addIntercept.mockReturnValueOnce(
      new Promise<string>((resolve) => (land = resolve))
    )
    const responder = new ReplayResponder([response(0, 'a')])
    responder.startTest()
    const armed = armNetworkReplay(transport, responder, log)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await armed).toBe(false)

    block('held')
    land('icpt-1')
    await vi.runAllTimersAsync()
    vi.useRealTimers()

    expect(transport.removeIntercept).toHaveBeenCalledWith('icpt-1')
    expect(transport.continueRequest).toHaveBeenCalledWith('held')
    expect(transport.provideResponse).not.toHaveBeenCalled()
  })
})

describe('seleniumInterceptTransport', () => {
  function fakeDriver(reply: unknown) {
    const listeners: ((raw: unknown) => void)[] = []
    const bidi = {
      send: vi.fn(async () => reply),
      subscribe: vi.fn(async () => undefined),
      socket: {
        on: (_e: 'message', cb: (raw: unknown) => void) => listeners.push(cb)
      }
    }
    return { driver: { getBidi: async () => bidi }, bidi, listeners }
  }

  it('fails a request over the driver’s BiDi connection, so a call the recording lacks never reaches the server', async () => {
    const { driver, bidi } = fakeDriver({ result: {} })
    const transport = await seleniumInterceptTransport(driver)
    await transport!.failRequest!('r9')
    expect(bidi.send).toHaveBeenCalledWith({
      method: 'network.failRequest',
      params: { request: 'r9' }
    })
  })

  it('adds the intercept over the driver’s BiDi connection, whichever shape the reply takes', async () => {
    for (const reply of [
      { result: { intercept: 'i1' } },
      { intercept: 'i1' }
    ]) {
      const { driver, bidi } = fakeDriver(reply)
      const transport = await seleniumInterceptTransport(driver)
      const params = addInterceptParams([URL_USER])
      expect(await transport!.addIntercept(params)).toBe('i1')
      expect(bidi.subscribe).toHaveBeenCalledWith('network.beforeRequestSent')
      expect(bidi.send).toHaveBeenCalledWith({
        method: 'network.addIntercept',
        params
      })
    }
  })

  it('hands on held requests read off the socket and sends the answers back', async () => {
    const { driver, bidi, listeners } = fakeDriver({
      result: { intercept: 'i1' }
    })
    const transport = (await seleniumInterceptTransport(driver))!
    const seen: BlockedRequest[] = []
    transport.onBlockedRequest((blocked) => seen.push(blocked))
    const frame = (method: string, isBlocked: boolean) =>
      JSON.stringify({
        method,
        params: {
          isBlocked,
          intercepts: ['i1'],
          request: { request: 'r1', method: 'GET', url: URL_USER }
        }
      })
    listeners.forEach((cb) => {
      cb(frame('network.beforeRequestSent', true))
      cb(frame('network.beforeRequestSent', false))
      cb(frame('network.responseCompleted', true))
      cb('not json')
    })
    expect(seen.map((b) => b.request)).toEqual(['r1'])

    await transport.continueRequest('r1')
    expect(bidi.send).toHaveBeenLastCalledWith({
      method: 'network.continueRequest',
      params: { request: 'r1' }
    })
  })

  it('rejects a command the browser answers with an error, which selenium-webdriver resolves', async () => {
    const { driver } = fakeDriver({
      type: 'error',
      error: 'invalid argument',
      message: 'bad header'
    })
    const transport = (await seleniumInterceptTransport(driver))!
    await expect(transport.continueRequest('r1')).rejects.toThrow(
      'network.continueRequest: invalid argument bad header'
    )
  })

  it('offers no transport for a driver without BiDi', async () => {
    expect(await seleniumInterceptTransport({})).toBeUndefined()
    expect(
      await seleniumInterceptTransport({ getBidi: async () => ({}) })
    ).toBeUndefined()
  })
})
