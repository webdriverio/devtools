import { TESTS_API } from '@wdio/devtools-shared'

import '@components/sidebar/explorer.js'
import type { DevtoolsSidebarExplorer } from '@components/sidebar/explorer.js'
import { FILE_SAVED_EVENT } from '@/controller/constants.js'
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

const RUN_ALL = 'header button[title="Run all"]'

const nativeFetch = globalThis.fetch
let posts: { url: string; body: Record<string, unknown> }[]

beforeEach(() => {
  posts = []
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    posts.push({ url: String(input), body: JSON.parse(String(init?.body)) })
    return Promise.resolve(new Response('{}', { status: 200 }))
  }
})

afterEach(() => {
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
  registry: Record<string, SuiteStatsFragment>[],
  metadata = mochaMetadata
) => {
  const explorer = await mountWithContext<DevtoolsSidebarExplorer>(
    'wdio-devtools-sidebar-explorer',
    [
      { context: suiteContext, value: registry },
      { context: metadataContext, value: metadata }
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

/** Watch starts with the first rerun, left out of what a test counts. */
async function runAll(explorer: DevtoolsSidebarExplorer) {
  shadow<HTMLButtonElement>(explorer, RUN_ALL)!.click()
  await settle(explorer)
  posts = []
}

/** A held save runs once the tree has been quiet for a second. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 1200))

const runs = () =>
  posts.filter(({ url }) => url === TESTS_API.run).map(({ body }) => body.uid)

describe('watch', () => {
  it('has no control in the toolbar, and starts with the first rerun', async () => {
    const explorer = await mountExplorer(suiteRegistry(profileSuite))
    expect(shadow(explorer, 'header [role="switch"]')).toBeNull()

    await save(explorer, profileSuite.file ?? SPEC_FILE)
    expect(posts).toEqual([])

    await runAll(explorer)
    await save(explorer, profileSuite.file ?? SPEC_FILE)
    expect(runs()).toEqual([profileSuite.uid])
  })

  it('is off with `watch: false` in the config', async () => {
    const explorer = await mountExplorer(suiteRegistry(profileSuite), {
      ...mochaMetadata,
      options: { ...(mochaMetadata.options as object), watch: false }
    })

    await runAll(explorer)
    await save(explorer, profileSuite.file ?? SPEC_FILE)
    expect(posts).toEqual([])
  })

  it('reruns the saved spec', async () => {
    const explorer = await mountExplorer(suiteRegistry(profileSuite))
    await runAll(explorer)

    const cleared: Event[] = []
    explorer.addEventListener('clear-execution-data', (e) => cleared.push(e))

    await save(explorer, profileSuite.file ?? SPEC_FILE)

    expect(runs()).toEqual([profileSuite.uid])
    // Another dashboard's rerun for this save may be under way, and the backend leaves this one out.
    expect(cleared).toEqual([])
  })

  it('leaves the first run to finish, then runs the save it held', async () => {
    const explorer = await mountExplorer(mixedStateRun.registry)
    await runAll(explorer)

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
    const explorer = await mountExplorer(finished)
    await runAll(explorer)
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
