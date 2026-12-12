// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BASELINE_API, NOTHING_TO_REPLAY } from '@wdio/devtools-shared'

import {
  BASELINE_RERUN_EVENT,
  clearBaseline,
  notifyApp,
  preserveRun,
  refusalReason,
  requestBaselineRerun,
  type BaselineRerunDetail
} from '../src/controller/baseline-api.js'

const entry = { uid: 'spec::flaky', entryType: 'test' as const }

let shown: string[] = []
const onMessage = (event: Event) =>
  shown.push(String((event as CustomEvent<string>).detail))

beforeEach(() => {
  shown = []
  window.addEventListener('app-logs', onMessage)
})

afterEach(() => {
  window.removeEventListener('app-logs', onMessage)
  vi.unstubAllGlobals()
})

const respond = (status: number, body: unknown) =>
  vi.fn(
    async () =>
      new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status
      })
  )

const offline = () =>
  vi.fn(async () => {
    throw new Error('offline')
  })

describe('preserveRun', () => {
  it('posts the entry as the baseline to keep', async () => {
    const fetch = respond(200, { ok: true })
    vi.stubGlobal('fetch', fetch)
    expect(await preserveRun(entry)).toBe(true)
    expect(fetch).toHaveBeenCalledWith(
      BASELINE_API.preserve,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ testUid: 'spec::flaky', scope: 'test' })
      })
    )
    expect(shown).toEqual([])
  })

  it('names the session to keep in a run that tags its sessions', async () => {
    const fetch = respond(200, { ok: true })
    vi.stubGlobal('fetch', fetch)
    expect(await preserveRun(entry, 'session-b')).toBe(true)
    expect(fetch).toHaveBeenCalledWith(
      BASELINE_API.preserve,
      expect.objectContaining({
        body: JSON.stringify({
          testUid: 'spec::flaky',
          scope: 'test',
          sessionId: 'session-b'
        })
      })
    )
  })

  it('shows why the backend refused to preserve, and stops the rerun', async () => {
    vi.stubGlobal('fetch', respond(409, { error: 'No captured data' }))
    expect(await preserveRun(entry)).toBe(false)
    expect(shown).toEqual(['Failed to preserve baseline: No captured data'])
  })

  it('shows an answer that is not JSON as it came', async () => {
    vi.stubGlobal('fetch', respond(502, 'Bad gateway'))
    expect(await preserveRun(entry)).toBe(false)
    expect(shown).toEqual(['Failed to preserve baseline: Bad gateway'])
  })

  it('shows an unreachable backend, and stops the rerun', async () => {
    vi.stubGlobal('fetch', offline())
    expect(await preserveRun(entry)).toBe(false)
    expect(shown).toEqual(['Preserve error: offline'])
  })
})

describe('clearBaseline', () => {
  it('asks the backend to drop the test’s baseline', async () => {
    const fetch = respond(200, { ok: true })
    vi.stubGlobal('fetch', fetch)
    await clearBaseline('spec::flaky')
    expect(fetch).toHaveBeenCalledWith(
      BASELINE_API.clear,
      expect.objectContaining({
        body: JSON.stringify({ testUid: 'spec::flaky' })
      })
    )
  })

  it('stays quiet when the backend is unreachable', async () => {
    vi.stubGlobal('fetch', offline())
    await expect(clearBaseline('spec::flaky')).resolves.toBeUndefined()
  })
})

describe('notifyApp', () => {
  it('hands the message to the dashboard notice', () => {
    notifyApp('Single-test execution is not supported by this framework.')
    expect(shown).toEqual([
      'Single-test execution is not supported by this framework.'
    ])
  })
})

describe('requestBaselineRerun', () => {
  it('asks whoever launches tests to rerun one against its baseline, live or replayed', () => {
    const asked: BaselineRerunDetail[] = []
    const onRerun = (event: Event) =>
      asked.push((event as CustomEvent<BaselineRerunDetail>).detail)
    window.addEventListener(BASELINE_RERUN_EVENT, onRerun)
    requestBaselineRerun({ testUid: 'spec::flaky', replay: true })
    requestBaselineRerun({ testUid: 'spec::flaky', replay: false })
    window.removeEventListener(BASELINE_RERUN_EVENT, onRerun)
    expect(asked).toEqual([
      { testUid: 'spec::flaky', replay: true },
      { testUid: 'spec::flaky', replay: false }
    ])
  })
})

describe('refusalReason', () => {
  it("reads the backend's own reason, so a refused replay says why", async () => {
    expect(
      await refusalReason(
        new Response(JSON.stringify({ error: NOTHING_TO_REPLAY }), {
          status: 422
        })
      )
    ).toBe(NOTHING_TO_REPLAY)
    expect(
      await refusalReason(new Response('Bad gateway', { status: 502 }))
    ).toBe('Bad gateway')
    expect(await refusalReason(new Response('', { status: 500 }))).toBe(
      'the backend answered 500'
    )
  })
})
