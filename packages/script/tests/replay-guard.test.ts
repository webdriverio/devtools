/** @vitest-environment happy-dom */
import { REPLAY_GUARD_GLOBAL } from '@wdio/devtools-shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NetworkRequestCollector } from '../src/collectors/networkRequests.js'

const realFetch = window.fetch
let fetchMock: ReturnType<typeof vi.fn>
let collector: NetworkRequestCollector
const guarded = (paths: string[]) => {
  ;(window as unknown as Record<string, unknown>)[REPLAY_GUARD_GLOBAL] = {
    paths
  }
}

beforeEach(() => {
  fetchMock = vi.fn(async () => new Response('{}'))
  window.fetch = fetchMock as unknown as typeof fetch
  collector = new NetworkRequestCollector()
})

afterEach(() => {
  delete (window as unknown as Record<string, unknown>)[REPLAY_GUARD_GLOBAL]
  collector.clear()
  window.fetch = realFetch
})

describe('the page guard in a replay', () => {
  it('refuses a fetch the recording never made, before it reaches the network, and lists it', async () => {
    guarded(['GET https://api.test/user'])
    await expect(window.fetch('https://api.test/extra')).rejects.toThrow(
      'Failed to fetch'
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(collector.takeReplayBlocked()).toEqual([
      'GET https://api.test/extra'
    ])
    expect(collector.takeReplayBlocked()).toEqual([])
  })

  it('lets through a recorded path, whatever its query', async () => {
    guarded(['GET https://api.test/socket.io/'])
    await window.fetch('https://api.test/socket.io/?EIO=4&t=new')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(collector.takeReplayBlocked()).toEqual([])
  })

  it('refuses nothing outside a replay', async () => {
    await window.fetch('https://api.test/anything')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(collector.takeReplayBlocked()).toEqual([])
  })

  it('ends a refused XHR as a network failure, without sending it', async () => {
    guarded(['GET https://api.test/user'])
    const xhr = new XMLHttpRequest()
    const seen: string[] = []
    for (const type of ['readystatechange', 'error', 'loadend', 'load']) {
      xhr.addEventListener(type, () => seen.push(type))
    }
    xhr.open('POST', 'https://api.test/user')
    xhr.send('{}')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(seen).toEqual(['readystatechange', 'error', 'loadend'])
    expect([xhr.readyState, xhr.status]).toEqual([4, 0])
    expect(collector.takeReplayBlocked()).toEqual([
      'POST https://api.test/user'
    ])
  })

  it('reads a reopened XHR from the browser again, and drops a failure still queued', async () => {
    guarded(['GET https://api.test/user'])
    const xhr = new XMLHttpRequest()
    const seen: string[] = []
    xhr.addEventListener('error', () => seen.push('error'))
    xhr.open('POST', 'https://api.test/user')
    xhr.send('{}')
    xhr.open('GET', 'https://api.test/user')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(seen).toEqual([])
    expect(xhr.readyState).toBe(XMLHttpRequest.OPENED)

    xhr.open('POST', 'https://api.test/user')
    xhr.send('{}')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(xhr.readyState).toBe(4)
    xhr.open('GET', 'https://api.test/user')
    expect(xhr.readyState).toBe(XMLHttpRequest.OPENED)
  })

  it('refuses a request the capture leaves out, but no local URL', async () => {
    guarded(['GET https://api.test/user'])
    await expect(
      window.fetch('https://api.test/.well-known/openid-configuration')
    ).rejects.toThrow('Failed to fetch')
    await window.fetch('data:text/plain,x')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(collector.takeReplayBlocked()).toEqual([
      'GET https://api.test/.well-known/openid-configuration'
    ])
  })

  it('fails a refused synchronous XHR within send(), as a browser does', () => {
    guarded(['GET https://api.test/user'])
    const xhr = new XMLHttpRequest()
    const seen: string[] = []
    xhr.addEventListener('error', () => seen.push('error'))
    xhr.open('POST', 'https://api.test/user', false)
    expect(() => xhr.send('{}')).toThrow(
      expect.objectContaining({ name: 'NetworkError' })
    )
    expect([xhr.readyState, xhr.status]).toEqual([4, 0])
    expect(seen).toEqual([])
    expect(collector.takeReplayBlocked()).toEqual([
      'POST https://api.test/user'
    ])
  })
})
