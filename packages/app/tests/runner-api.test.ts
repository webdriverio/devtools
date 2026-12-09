// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NOTHING_TO_REPLAY,
  NOTHING_TO_REPLAY_STATUS,
  TESTS_API
} from '@wdio/devtools-shared'

import {
  isNothingToReplay,
  notifyRefusal,
  postToRunner
} from '../src/controller/runner-api.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const respond = (status: number, body: string) =>
  vi.fn(async () => new Response(body, { status }))

describe('postToRunner', () => {
  it('posts the body as JSON and reports no refusal when the runner accepts it', async () => {
    const fetch = respond(200, '{}')
    vi.stubGlobal('fetch', fetch)

    expect(await postToRunner(TESTS_API.stop, {})).toBeUndefined()
    expect(fetch).toHaveBeenCalledWith(TESTS_API.stop, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    })
  })

  it("returns a refusal's status with the backend's reason", async () => {
    vi.stubGlobal(
      'fetch',
      respond(
        NOTHING_TO_REPLAY_STATUS,
        JSON.stringify({ error: NOTHING_TO_REPLAY })
      )
    )

    expect(await postToRunner(TESTS_API.stop, {})).toEqual({
      status: NOTHING_TO_REPLAY_STATUS,
      reason: NOTHING_TO_REPLAY
    })
  })

  it('reports an unreachable backend as status 0', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      })
    )

    expect(await postToRunner(TESTS_API.stop, {})).toEqual({
      status: 0,
      reason: 'offline'
    })
  })
})

describe('isNothingToReplay', () => {
  it('is true only for the nothing-to-replay status', () => {
    expect(
      isNothingToReplay({ status: NOTHING_TO_REPLAY_STATUS, reason: '' })
    ).toBe(true)
    expect(isNothingToReplay({ status: 409, reason: '' })).toBe(false)
    expect(isNothingToReplay(undefined)).toBe(false)
  })
})

describe('notifyRefusal', () => {
  it("shows the refusal's reason in the dashboard's notice", () => {
    const shown: string[] = []
    const onMessage = (event: Event) =>
      shown.push(String((event as CustomEvent<string>).detail))
    window.addEventListener('app-logs', onMessage)
    notifyRefusal({ status: 500, reason: 'runner unavailable' })
    window.removeEventListener('app-logs', onMessage)

    expect(shown).toEqual(['Test runner error: runner unavailable'])
  })
})
