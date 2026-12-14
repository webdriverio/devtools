import { describe, it, expect, vi } from 'vitest'
import { BidiNetworkEvents, buildBidiSinks } from '@wdio/devtools-core'
import { SessionCapturer } from '../src/session.js'

vi.mock('ws')
vi.mock('node:fs/promises')

/** What the BiDi listeners feed: core's rows, landing in this capturer. */
const networkOf = (capturer: SessionCapturer) =>
  new BidiNetworkEvents(buildBidiSinks(capturer), () => {})

const sent = (
  id: string,
  url = 'https://randomuser.me/api/',
  redirectCount = 0
) => ({
  request: { request: id, url, method: 'GET', headers: [] },
  redirectCount,
  timestamp: 1000
})
const completed = (id: string, redirectCount = 0) => ({
  request: { request: id },
  redirectCount,
  response: { status: 200, headers: [] },
  timestamp: 1100
})

describe('SessionCapturer: a replayed rerun', () => {
  it('marks the row of a request answered from the recording, and no other', () => {
    const capturer = new SessionCapturer()
    const network = networkOf(capturer)
    capturer.replayedRequests.answering('API')
    network.requestSent(sent('API'))
    network.responseCompleted(completed('API'))
    network.requestSent(sent('PAGE', 'https://randomuser.me/'))
    network.responseCompleted(completed('PAGE'))
    expect(
      capturer.networkRequests.map((row) => [row.url, row.replayed ?? false])
    ).toEqual([
      ['https://randomuser.me/api/', true],
      ['https://randomuser.me/', false]
    ])
  })

  it('marks a redirect hop by its own hop, not by the request it continues', () => {
    const capturer = new SessionCapturer()
    const network = networkOf(capturer)
    capturer.replayedRequests.answering('R#1')
    network.requestSent(sent('R'))
    network.responseCompleted(completed('R', 0))
    network.requestSent(sent('R', 'https://randomuser.me/next', 1))
    network.responseCompleted(completed('R', 1))
    expect(capturer.networkRequests.map((row) => row.replayed)).toEqual([
      undefined,
      true
    ])
  })

  it('marks a replayed request the browser then gave up on', () => {
    const capturer = new SessionCapturer()
    const network = networkOf(capturer)
    capturer.replayedRequests.answering('API')
    network.requestSent(sent('API'))
    network.fetchError({
      request: { request: 'API' },
      errorText: 'net::ERR_ABORTED'
    })
    expect(capturer.networkRequests[0]).toMatchObject({
      error: 'net::ERR_ABORTED',
      replayed: true
    })
  })
})
