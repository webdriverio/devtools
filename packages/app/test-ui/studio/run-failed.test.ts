// The failed tests run again from under the list, one after the other.

import { RUN_OVERTAKEN_STATUS, TESTS_API } from '@wdio/devtools-shared'

import type { DevtoolsStudio } from '@components/studio/studio.js'
import type { TestStatsFragment } from '@/controller/types.js'

import { LOGIN_URL } from '../shell/fixtures.js'
import { COMMANDS, failing, passing, step } from './run.js'
import { settle } from '../support/mount.js'
import { act, mountStudio, registryOf } from './fixtures.js'

const AGAIN = 'Run the 2 failed again'
const other = { ...failing, uid: 'other', title: 'also fails' }
const running = (test: TestStatsFragment): TestStatsFragment => ({
  ...test,
  state: 'running',
  end: undefined,
  error: undefined
})
const passes = (test: TestStatsFragment): TestStatsFragment => ({
  ...test,
  state: 'passed',
  error: undefined
})

interface Run {
  body: Record<string, unknown>
  /** What the backend answers: once the run has started, or lost its turn. */
  answer: (status: number) => void
}

const nativeFetch = globalThis.fetch
let runs: Run[]

const asked = () => runs.map(({ body }) => body.uid)

describe('the failed tests run again', () => {
  beforeEach(() => {
    runs = []
    globalThis.fetch = (input, init) =>
      new Promise((resolve) => {
        const answer = (status: number) =>
          resolve(new Response('{"error":"no"}', { status }))
        if (String(input).endsWith(TESTS_API.run)) {
          runs.push({ body: JSON.parse(String(init?.body)), answer })
        } else {
          answer(200)
        }
      })
  })

  afterEach(async () => {
    // The queue outlives the view, so it is ended here.
    runs.forEach(({ answer }) => answer(RUN_OVERTAKEN_STATUS))
    await browser.pause(20)
    globalThis.fetch = nativeFetch
  })

  const show = async (
    studio: DevtoolsStudio,
    ...tests: TestStatsFragment[]
  ) => {
    studio.suites = registryOf([passing, ...tests])
    await settle(studio)
  }

  /** The first of the two failed tests is on, and the other waits. */
  const start = async () => {
    const studio = await mountStudio(
      COMMANDS,
      registryOf([passing, failing, other])
    )
    const button = await browser.waitUntil(() => act(studio, AGAIN))
    ;(button as HTMLElement).click()
    expect(asked()).toEqual([failing.uid])
    runs[0].answer(200)
    await show(studio, running(failing), other)
    studio.commands = [
      ...COMMANDS.slice(0, 2),
      step(6, failing.uid, { command: 'url', args: [LOGIN_URL] })
    ]
    await browser.waitUntil(() => !act(studio, AGAIN) && runs.length === 2)
    return studio
  }

  it('asks for the next to wait its turn, and is one run to the eye', async () => {
    const studio = await start()
    expect(asked()).toEqual([failing.uid, other.uid])
    expect(runs[1].body).toMatchObject({ afterRun: true, runAll: false })

    // Its process is still closing: nothing runs, and still the run is not over.
    await show(studio, passes(failing), other)
    expect(act(studio, 'Stop')).toBeTruthy()

    runs[1].answer(200)
    await show(studio, passes(failing), running(other))
    await show(studio, passes(failing), passes(other))
    await browser.waitUntil(() => !act(studio, 'Stop'))
    expect(act(studio, AGAIN)).toBeFalsy()
  })

  it('is over when the next one lost its turn', async () => {
    const studio = await start()
    const notices: Event[] = []
    const note = (event: Event) => notices.push(event)
    window.addEventListener('app-logs', note)
    runs[1].answer(RUN_OVERTAKEN_STATUS)
    await show(studio, failing, other)
    await browser.waitUntil(() => act(studio, AGAIN))
    window.removeEventListener('app-logs', note)
    expect(asked()).toHaveLength(2)
    expect(notices).toHaveLength(0)
  })

  it('is not offered for one failed test, whose own button does it', async () => {
    const studio = await mountStudio()
    expect(act(studio, 'Run the 1 failed again')).toBeFalsy()
  })
})
