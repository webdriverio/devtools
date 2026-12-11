import { describe, it, expect, vi } from 'vitest'
import { SessionCapturer } from '../src/session.js'

vi.mock('ws')
vi.mock('node:fs/promises')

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
    capturer.replayedRequests.answering('API')
    capturer.handleNetworkRequestStarted(sent('API'))
    capturer.handleNetworkResponseCompleted(completed('API'))
    capturer.handleNetworkRequestStarted(sent('PAGE', 'https://randomuser.me/'))
    capturer.handleNetworkResponseCompleted(completed('PAGE'))
    expect(
      capturer.networkRequests.map((row) => [row.url, row.replayed ?? false])
    ).toEqual([
      ['https://randomuser.me/api/', true],
      ['https://randomuser.me/', false]
    ])
  })

  it('marks a redirect hop by its own hop, not by the request it continues', () => {
    const capturer = new SessionCapturer()
    capturer.replayedRequests.answering('R#1')
    capturer.handleNetworkRequestStarted(sent('R'))
    capturer.handleNetworkResponseCompleted(completed('R', 0))
    capturer.handleNetworkRequestStarted(
      sent('R', 'https://randomuser.me/next', 1)
    )
    capturer.handleNetworkResponseCompleted(completed('R', 1))
    expect(capturer.networkRequests.map((row) => row.replayed)).toEqual([
      undefined,
      true
    ])
  })

  it('marks a replayed request the browser then gave up on', () => {
    const capturer = new SessionCapturer()
    capturer.replayedRequests.answering('API')
    capturer.handleNetworkRequestStarted(sent('API'))
    capturer.handleNetworkFetchError({
      request: { request: 'API' },
      errorText: 'net::ERR_ABORTED'
    })
    expect(capturer.networkRequests[0]).toMatchObject({
      error: 'net::ERR_ABORTED',
      replayed: true
    })
  })
})
