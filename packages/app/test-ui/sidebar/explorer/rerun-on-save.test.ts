import { TESTS_API } from '@wdio/devtools-shared'

import '@components/sidebar/explorer.js'
import type { DevtoolsSidebarExplorer } from '@components/sidebar/explorer.js'
import { FILE_SAVED_EVENT, RERUN_ON_SAVE_KEY } from '@/controller/constants.js'
import { metadataContext, suiteContext } from '@/controller/context.js'
import type { SuiteStatsFragment } from '@/controller/types.js'

import { mountWithContext, settle } from '../../support/mount.js'
import { shadow } from '../../support/queries.js'
import {
  FINISHED_AT,
  mixedStateRun,
  mochaMetadata,
  profileSuite,
  SPEC_FILE,
  suiteRegistry
} from '../fixtures.js'

const TOGGLE = 'header button.save-switch'

const nativeFetch = globalThis.fetch
let posts: { url: string; body: Record<string, unknown> }[]

beforeEach(() => {
  localStorage.removeItem(RERUN_ON_SAVE_KEY)
  posts = []
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    posts.push({ url: String(input), body: JSON.parse(String(init?.body)) })
    return Promise.resolve(new Response('{}', { status: 200 }))
  }
})

afterEach(() => {
  localStorage.removeItem(RERUN_ON_SAVE_KEY)
  globalThis.fetch = nativeFetch
})

/** The mixed run once its running test has passed. */
const finished = suiteRegistry({
  ...mixedStateRun.suite,
  end: FINISHED_AT,
  tests: mixedStateRun.suite.tests?.map((test) =>
    test.state === 'running'
      ? { ...test, state: 'passed', end: FINISHED_AT }
      : test
  )
})

const mountExplorer = async (
  registry: Record<string, SuiteStatsFragment>[]
) => {
  const explorer = await mountWithContext<DevtoolsSidebarExplorer>(
    'wdio-devtools-sidebar-explorer',
    [
      { context: suiteContext, value: registry },
      { context: metadataContext, value: mochaMetadata }
    ]
  )
  await settle(explorer)
  return explorer
}

async function save(explorer: Element, file: string, recorded = true) {
  window.dispatchEvent(
    new CustomEvent(FILE_SAVED_EVENT, { detail: { file, recorded, save: 1 } })
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  await settle(explorer as DevtoolsSidebarExplorer)
}

/** A held save runs once the tree has been quiet for a second. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 1200))

const runs = () =>
  posts.filter(({ url }) => url === TESTS_API.run).map(({ body }) => body.uid)

describe('rerun on save', () => {
  it('is off until pressed, then asks for saves and is on in the next dashboard', async () => {
    const explorer = await mountExplorer(suiteRegistry(profileSuite))
    const toggle = shadow<HTMLButtonElement>(explorer, TOGGLE)!
    await save(explorer, profileSuite.file ?? SPEC_FILE)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(posts).toEqual([])

    toggle.click()
    await settle(explorer)

    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(posts.map(({ url }) => url)).toEqual([TESTS_API.watch])

    const next = await mountExplorer(suiteRegistry(profileSuite))
    expect(shadow(next, TOGGLE)?.getAttribute('aria-checked')).toBe('true')
    expect(posts).toHaveLength(2)
  })

  it('reruns the saved spec', async () => {
    localStorage.setItem(RERUN_ON_SAVE_KEY, 'true')
    const explorer = await mountExplorer(suiteRegistry(profileSuite))

    const cleared: Event[] = []
    explorer.addEventListener('clear-execution-data', (e) => cleared.push(e))

    await save(explorer, profileSuite.file ?? SPEC_FILE)

    expect(runs()).toEqual([profileSuite.uid])
    // Another dashboard's rerun for this save may be under way, and the backend leaves this one out.
    expect(cleared).toEqual([])
  })

  it('leaves the first run to finish, then runs the save it held', async () => {
    localStorage.setItem(RERUN_ON_SAVE_KEY, 'true')
    const explorer = await mountExplorer(mixedStateRun.registry)

    await save(explorer, SPEC_FILE)
    expect(runs()).toEqual([])

    explorer.suites = finished
    await settle(explorer)
    await quiet()

    expect(runs()).toEqual([mixedStateRun.suite.uid])
    // The worker may still be encoding its video, and a plain rerun would stop it.
    expect(posts[posts.length - 1].body.afterRun).toBe(true)
  })

  it('runs once more for a file the run writes itself, not for ever', async () => {
    localStorage.setItem(RERUN_ON_SAVE_KEY, 'true')
    const explorer = await mountExplorer(finished)
    const written = '/repo/test/generated.ts'

    await save(explorer, SPEC_FILE)
    for (let run = 0; run < 3; run++) {
      explorer.suites = mixedStateRun.registry
      await settle(explorer)
      await save(explorer, written, false)
      explorer.suites = finished
      await settle(explorer)
      await quiet()
    }

    expect(runs()).toHaveLength(2)
  })
})
