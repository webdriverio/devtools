import {
  BASELINE_API,
  DEFAULT_PARALLEL,
  NOTHING_TO_REPLAY,
  NOTHING_TO_REPLAY_STATUS,
  TESTS_API
} from '@wdio/devtools-shared'
import type { Metadata, PreservedAttempt } from '@wdio/devtools-shared'

import '@components/sidebar/explorer.js'
import type { DevtoolsSidebarExplorer } from '@components/sidebar/explorer.js'
import type { ExplorerTestEntry } from '@components/sidebar/test-suite.js'
import type {
  StatusFilterDetail,
  TestRunDetail,
  StatusFilter
} from '@components/sidebar/types.js'
import { requestBaselineRerun } from '@/controller/baseline-api.js'
import {
  OPEN_DOCK_TAB_EVENT,
  REVEAL_TEST_EVENT
} from '@/controller/constants.js'
import {
  baselineContext,
  metadataContext,
  suiteContext
} from '@/controller/context.js'
import type { SuiteStatsFragment } from '@/controller/types.js'

import { mount, mountWithContext, settle } from '../../support/mount.js'
import type { ContextValue } from '../../support/mount.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'
import {
  cucumberMetadata,
  FEATURE_FILE,
  FINISHED_AT,
  gherkinRun,
  mixedStateRun,
  mochaMetadata,
  mochaRunnerOptions,
  nestedRun,
  noRunAllMetadata,
  profileSuite,
  SPEC_FILE,
  suiteFragment,
  suiteRegistry,
  testFragment
} from '../fixtures.js'

const EXPLORER = 'wdio-devtools-sidebar-explorer'
const ENTRY = 'wdio-test-entry'
const GROUP = 'wdio-test-suite'
/** A suite's group of children; the file row's group, which holds the outermost suites, is not one. */
const NESTED_GROUP =
  'wdio-test-entry:not([suite-type="file"]) > wdio-test-suite[slot="children"]'
const ROOT_ROW = 'wdio-test-entry[root]'
/** An outermost suite: the first row under its spec file's row. */
const OUTER_SUITE = `${ROOT_ROW} > wdio-test-suite > wdio-test-entry`
const TEST_ROW = 'wdio-test-entry[entry-type="test"]'
const SELECTED_ROW = 'wdio-test-entry[selected]'
const REVEALED_ROW = 'wdio-test-entry[revealed]'
/** A suite's or test's row: the spec file's row above them only groups them, and has its own cases. */
const TREE_ROW = 'wdio-test-entry:not([suite-type="file"])'
const ROW_LABEL = `${TREE_ROW} > label`
const EMPTY_STATE = 'p.text-disabledForeground'
// Located by its icon, not its title: the title carries the refusal reason when
// the runner cannot run everything, so a title selector would stop matching
// exactly in the specs that need the button most.
const RUN_ALL_BUTTON = 'header button:has(icon-mdi-play)'
const STOP_ALL_BUTTON = 'header button[title="Stop"]'
const EXPAND_ALL_ICON = 'header icon-mdi-expand-all'
const COLLAPSE_ALL_ICON = 'header icon-mdi-collapse-all'
const ROW_LABEL_BUTTON = 'section.row > .row-label'
const CHEVRON_BUTTON = 'section.row > button'
const CHILDREN_SLOT = 'slot[name="children"]'
const RUN_BUTTON = 'nav.row-actions button:has(icon-mdi-play)'
const STOP_BUTTON = 'nav.row-actions button:has(icon-mdi-square)'
const RERUN_BUTTON =
  'nav.row-actions button:has(icon-lucide-git-compare-arrows)'
const NOT_RUN_ICON = 'icon-lucide-circle-dashed'

const CUCUMBER_REASON =
  'Single-test execution is not supported by this framework.'

/** A run-all refusal is its own reason: it is not a suite run, and the runners
 *  that refuse it can run suites perfectly well. */
const RUN_ALL_REASON =
  'Running every test at once is not supported by this framework.'

interface RecordedRequest {
  url: string
  body: Record<string, unknown>
}

const nativeFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = nativeFetch
})

/** The explorer reaches the runner over `fetch`; a component test starts no
 *  backend, so the requests are recorded rather than sent. */
function recordBackend(
  options: {
    failing?: boolean
    respond?: (request: RecordedRequest) => Response | undefined
  } = {}
): RecordedRequest[] {
  const requests: RecordedRequest[] = []
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const request: RecordedRequest = {
      url: String(input),
      body: init?.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : {}
    }
    requests.push(request)
    return Promise.resolve(
      options.respond?.(request) ??
        (options.failing
          ? new Response('runner unavailable', { status: 500 })
          : new Response('{}', { status: 200 }))
    )
  }
  return requests
}

/** A backend that refuses a replay because the baseline recorded nothing this browser can be served. */
const refuseReplays = (request: RecordedRequest) =>
  request.url === TESTS_API.run && request.body.replayFrom
    ? new Response(JSON.stringify({ error: NOTHING_TO_REPLAY }), {
        status: NOTHING_TO_REPLAY_STATUS
      })
    : undefined

/** Let the awaited fetch inside the explorer's handlers settle. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

async function mountExplorer(
  registry: Record<string, SuiteStatsFragment>[],
  metadata?: Metadata,
  baselines?: Map<string, PreservedAttempt>
): Promise<DevtoolsSidebarExplorer> {
  const contexts: ContextValue[] = [{ context: suiteContext, value: registry }]
  if (metadata) {
    contexts.push({ context: metadataContext, value: metadata })
  }
  if (baselines) {
    contexts.push({ context: baselineContext, value: baselines })
  }
  const explorer = await mountWithContext<DevtoolsSidebarExplorer>(
    EXPLORER,
    contexts
  )
  await settle(explorer)
  // The rows render in their own update cycle, so their shadow content is only
  // there once each has settled too.
  for (const row of shadowAll<ExplorerTestEntry>(explorer, ENTRY)) {
    await settle(row)
  }
  return explorer
}

function rowByUid(explorer: Element, uid: string): ExplorerTestEntry {
  const row = shadow<ExplorerTestEntry>(explorer, `${ENTRY}[uid="${uid}"]`)
  if (!row) {
    throw new Error(`no row rendered for uid "${uid}"`)
  }
  return row
}

/** A row renders its group in a second section beside the label row, so the
 *  children slot is the only stable handle on the thing that hides. */
const childrenHidden = (row: Element) =>
  shadow(row, CHILDREN_SLOT)?.parentElement?.classList.contains('hidden')

/** A tree-wide collapse reaches the rows by attribute, so the explorer settling
 *  is not enough — every row it just touched has to re-render too. */
async function settleTree(explorer: DevtoolsSidebarExplorer): Promise<void> {
  await settle(explorer)
  for (const row of shadowAll<ExplorerTestEntry>(explorer, ENTRY)) {
    await settle(row)
  }
  await settle(explorer)
}

const rowLabels = (explorer: Element) => texts(explorer, ROW_LABEL)

const rowStates = (explorer: Element) =>
  shadowAll(explorer, TREE_ROW).map((row) => row.getAttribute('state'))

const rowUids = (explorer: Element, selector = TREE_ROW) =>
  shadowAll(explorer, selector).map((row) => row.getAttribute('uid'))

const applyQuery = (filterQuery: string) =>
  window.dispatchEvent(
    new CustomEvent('app-test-filter', { detail: { filterQuery } })
  )

const applyStatus = (status: StatusFilter | null) =>
  window.dispatchEvent(
    new CustomEvent<StatusFilterDetail>('app-status-filter', {
      detail: { status }
    })
  )

async function capture<T>(
  target: EventTarget,
  type: string,
  act: () => void
): Promise<CustomEvent<T>[]> {
  const received: CustomEvent<T>[] = []
  const listener = (event: Event) => received.push(event as CustomEvent<T>)
  target.addEventListener(type, listener)
  try {
    act()
    // Reading a fetch Response body is not a microtask, so a handler that
    // awaits `response.text()` before dispatching lands a tick or two after
    // the click — one flush is not enough to see it.
    for (let tick = 0; tick < 10 && received.length === 0; tick += 1) {
      await flush()
    }
  } finally {
    target.removeEventListener(type, listener)
  }
  return received
}

describe('wdio-devtools-sidebar-explorer', () => {
  describe('tree construction', () => {
    it('renders a row for the root suite and one for each of its tests', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(rowLabels(explorer)).toEqual(mixedStateRun.rowLabels)
      expect(shadowAll(explorer, TEST_ROW)).toHaveLength(4)
    })

    it("nests a suite's tests in a group inside its own row", async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(shadowAll(explorer, NESTED_GROUP)).toHaveLength(1)
      expect(rowUids(explorer, `${NESTED_GROUP} > ${ENTRY}`)).toEqual([
        mixedStateRun.passing.uid,
        mixedStateRun.failing.uid,
        mixedStateRun.running.uid,
        mixedStateRun.skipped.uid
      ])
      expect(
        rowByUid(explorer, mixedStateRun.suite.uid).hasAttribute('has-children')
      ).toBe(true)
    })

    it("marks only the spec file's row, above the outermost suite, as a root row", async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(rowUids(explorer, ROOT_ROW)).toEqual([`file:${SPEC_FILE}`])
    })

    it('carries the reported state of every test onto its row', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(rowStates(explorer)).toEqual([
        'running',
        'passed',
        'failed',
        'running',
        'skipped'
      ])
    })

    it('derives a running suite from a test that is still running', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(
        rowByUid(explorer, mixedStateRun.suite.uid).getAttribute('state')
      ).toBe('running')
    })

    it('derives a failed suite from a failed test once nothing runs', async () => {
      const suite = suiteFragment('report-suite', 'Reporting', {
        tests: [
          testFragment('report-summary', 'writes the summary', {
            state: 'passed',
            end: FINISHED_AT
          }),
          testFragment('report-failures', 'writes the failures', {
            state: 'failed',
            end: FINISHED_AT
          })
        ]
      })
      const explorer = await mountExplorer(suiteRegistry(suite))

      expect(rowByUid(explorer, suite.uid).getAttribute('state')).toBe('failed')
    })

    it('derives a passed suite when none of its tests failed', async () => {
      const explorer = await mountExplorer(suiteRegistry(profileSuite))

      expect(rowByUid(explorer, profileSuite.uid).getAttribute('state')).toBe(
        'passed'
      )
    })

    it('derives a failed feature from a failure inside one of its scenarios', async () => {
      const scenario = suiteFragment('audit-scenario', 'Exports the audit', {
        type: 'scenario',
        parent: 'Auditing',
        tests: [
          testFragment('audit-csv', 'writes a csv', {
            state: 'passed',
            end: FINISHED_AT
          }),
          testFragment('audit-signature', 'signs the export', {
            state: 'failed',
            end: FINISHED_AT
          })
        ]
      })
      const feature = suiteFragment('audit-feature', 'Auditing', {
        suites: [scenario]
      })
      const explorer = await mountExplorer(suiteRegistry(feature, scenario))

      expect(rowByUid(explorer, feature.uid).getAttribute('state')).toBe(
        'failed'
      )
      expect(rowByUid(explorer, scenario.uid).getAttribute('state')).toBe(
        'failed'
      )
    })

    it('derives a running suite from a queued test next to a finished one', async () => {
      // Nightwatch-Cucumber leaves the feature state undefined, so a terminal
      // child alongside a queued one is the only signal the run is in progress.
      const suite = suiteFragment('audit-suite', 'Auditing', {
        tests: [
          testFragment('audit-csv', 'writes a csv', {
            state: 'passed',
            end: FINISHED_AT
          }),
          testFragment('audit-archive', 'archives the export', {
            state: 'pending'
          })
        ]
      })
      const explorer = await mountExplorer(suiteRegistry(suite))

      expect(rowByUid(explorer, suite.uid).getAttribute('state')).toBe(
        'running'
      )
    })

    it('shows a test that finished without a reported state as passed', async () => {
      const finished = testFragment('report-done', 'writes the report', {
        end: FINISHED_AT
      })
      const suite = suiteFragment('report-suite', 'Reporting', {
        tests: [finished]
      })
      const explorer = await mountExplorer(suiteRegistry(suite))

      expect(rowByUid(explorer, finished.uid).getAttribute('state')).toBe(
        'passed'
      )
    })

    it('shows a test that never started as pending with the not-run icon', async () => {
      const never = testFragment('report-archive', 'archives the report')
      const suite = suiteFragment('report-suite', 'Reporting', {
        tests: [never]
      })
      const explorer = await mountExplorer(suiteRegistry(suite))

      const row = rowByUid(explorer, never.uid)
      expect(row.getAttribute('state')).toBe('pending')
      expect(shadowAll(row, NOT_RUN_ICON)).toHaveLength(1)
    })

    it('tags a suite whose children are suites as a feature', async () => {
      const explorer = await mountExplorer(nestedRun.registry)

      expect(
        rowByUid(explorer, nestedRun.feature.uid).getAttribute('suite-type')
      ).toBe('feature')
      expect(
        rowByUid(explorer, nestedRun.scenario.uid).getAttribute('suite-type')
      ).toBe('scenario')
    })

    it('keeps a nested suite out of the root list even though the registry lists it flat', async () => {
      const explorer = await mountExplorer(nestedRun.registry)

      expect(rowUids(explorer, OUTER_SUITE)).toEqual([nestedRun.feature.uid])
      expect(rowLabels(explorer)).toEqual(nestedRun.rowLabels)
    })

    it('renders one row for a suite that arrives in more than one registry chunk', async () => {
      const explorer = await mountExplorer([
        ...mixedStateRun.registry,
        ...mixedStateRun.registry
      ])

      expect(rowLabels(explorer)).toEqual(mixedStateRun.rowLabels)
    })

    it('renders nothing at all until the suite registry arrives', async () => {
      const explorer = await mount<DevtoolsSidebarExplorer>(EXPLORER)

      expect(shadowAll(explorer, 'header')).toHaveLength(0)
      expect(shadowAll(explorer, GROUP)).toHaveLength(0)
    })

    it('shows the empty state when the registry holds no suites', async () => {
      const explorer = await mountExplorer([])

      expect(text(shadow(explorer, 'header h3'))).toBe('Tests')
      expect(text(shadow(explorer, EMPTY_STATE))).toBe('No tests to display')
      expect(shadowAll(explorer, ENTRY)).toHaveLength(0)
    })

    it('renders a suite with no tests as a single childless row', async () => {
      const empty = suiteFragment('empty-suite', 'Reporting', { tests: [] })
      const explorer = await mountExplorer(suiteRegistry(empty))

      expect(rowLabels(explorer)).toEqual(['Reporting'])
      expect(shadowAll(explorer, NESTED_GROUP)).toHaveLength(0)
      expect(rowByUid(explorer, empty.uid).hasAttribute('has-children')).toBe(
        false
      )
    })
  })

  // `sidebar/fixtures.ts`'s `rowProps` re-implements this projection for the row
  // specs, so only an explorer-rendered row can catch a regression in it. Read
  // back as PROPERTIES rather than attributes: the explorer writes the attribute
  // names (`full-title`, `call-source`, `feature-line`, …) and the row declares
  // which property each converts into, so a rename on either side lands here.
  describe('row projection', () => {
    it('hands a test row every identity field of its fragment', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      const row = rowByUid(explorer, mixedStateRun.failing.uid)
      expect(row.entryType).toBe('test')
      expect(row.labelText).toBe(mixedStateRun.failing.title)
      expect(row.fullTitle).toBe(mixedStateRun.failing.fullTitle)
      expect(row.callSource).toBe(mixedStateRun.failing.callSource)
      expect(row.specFile).toBe(SPEC_FILE)
    })

    it('hands a suite row its own type and children flag', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      const row = rowByUid(explorer, mixedStateRun.suite.uid)
      expect(row.entryType).toBe('suite')
      expect(row.suiteType).toBe('suite')
      expect(row.hasChildren).toBe(true)
      expect(row.fullTitle).toBe(mixedStateRun.suite.title)
    })

    it('carries the feature coordinates of a Gherkin scenario onto its rows', async () => {
      const explorer = await mountExplorer(suiteRegistry(gherkinRun.scenario))

      const scenario = rowByUid(explorer, gherkinRun.scenario.uid)
      expect(scenario.suiteType).toBe('scenario')
      expect(scenario.featureFile).toBe(FEATURE_FILE)
      expect(scenario.featureLine).toBe(gherkinRun.scenario.featureLine)

      const step = rowByUid(explorer, gherkinRun.failingStep.uid)
      expect(step.featureFile).toBe(FEATURE_FILE)
      expect(step.featureLine).toBe(gherkinRun.failingStep.featureLine)
    })

    it('forwards the coordinates it projected in the run request', async () => {
      // The whole path in one go: the explorer writes the attributes, the row
      // reads them back into its run detail, and the explorer posts that detail.
      const requests = recordBackend()
      const explorer = await mountExplorer(
        suiteRegistry(gherkinRun.scenario),
        mochaMetadata
      )

      shadow(rowByUid(explorer, gherkinRun.scenario.uid), RUN_BUTTON)?.click()

      expect(requests).toHaveLength(1)
      expect(requests[0]?.body.specFile).toBe(FEATURE_FILE)
      expect(requests[0]?.body.featureFile).toBe(FEATURE_FILE)
      expect(requests[0]?.body.featureLine).toBe(
        gherkinRun.scenario.featureLine
      )
      expect(requests[0]?.body.suiteType).toBe('scenario')
    })
  })

  describe('filtering', () => {
    it('narrows the tree to the tests matching the filter query', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      applyQuery('discount')
      await settle(explorer)

      expect(rowLabels(explorer)).toEqual([
        mixedStateRun.suite.title,
        mixedStateRun.failing.title
      ])
    })

    it('matches the filter query without regard to case', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      applyQuery('DISCOUNT')
      await settle(explorer)

      expect(rowLabels(explorer)).toEqual([
        mixedStateRun.suite.title,
        mixedStateRun.failing.title
      ])
    })

    it('drops a sibling suite when none of its tests match the query', async () => {
      const explorer = await mountExplorer(
        suiteRegistry(mixedStateRun.suite, profileSuite)
      )
      expect(rowUids(explorer, OUTER_SUITE)).toHaveLength(2)

      applyQuery('discount')
      await settle(explorer)

      expect(rowUids(explorer, OUTER_SUITE)).toEqual([mixedStateRun.suite.uid])
    })

    it('keeps a suite whose own title matches even when none of its tests do', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      applyQuery('flow')
      await settle(explorer)

      expect(rowLabels(explorer)).toEqual([mixedStateRun.suite.title])
      expect(
        rowByUid(explorer, mixedStateRun.suite.uid).hasAttribute('has-children')
      ).toBe(false)
    })

    it('shows the empty state when the filter query matches nothing', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      applyQuery('regression')
      await settle(explorer)

      expect(shadowAll(explorer, ENTRY)).toHaveLength(0)
      expect(text(shadow(explorer, EMPTY_STATE))).toBe('No tests to display')
    })

    it('restores the whole tree when the filter query is cleared', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      applyQuery('discount')
      await settle(explorer)
      applyQuery('')
      await settle(explorer)

      expect(rowLabels(explorer)).toEqual(mixedStateRun.rowLabels)
    })

    it('narrows the tree to the tests in a single status', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      applyStatus('failed')
      await settle(explorer)

      expect(rowLabels(explorer)).toEqual([
        mixedStateRun.suite.title,
        mixedStateRun.failing.title
      ])
    })

    it('keeps the running test when the status filter is running', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      applyStatus('running')
      await settle(explorer)

      expect(rowLabels(explorer)).toEqual([
        mixedStateRun.suite.title,
        mixedStateRun.running.title
      ])
    })

    it('drops a suite with no test in the filtered status', async () => {
      const explorer = await mountExplorer(
        suiteRegistry(mixedStateRun.suite, profileSuite)
      )

      applyStatus('failed')
      await settle(explorer)

      expect(rowUids(explorer, OUTER_SUITE)).toEqual([mixedStateRun.suite.uid])
    })

    it('shows the empty state when no test is in the filtered status', async () => {
      const explorer = await mountExplorer(suiteRegistry(profileSuite))

      applyStatus('failed')
      await settle(explorer)

      expect(shadowAll(explorer, ENTRY)).toHaveLength(0)
      expect(text(shadow(explorer, EMPTY_STATE))).toBe('No tests to display')
    })

    it('restores the whole tree when the status filter is cleared', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      applyStatus('failed')
      await settle(explorer)
      applyStatus(null)
      await settle(explorer)

      expect(rowLabels(explorer)).toEqual(mixedStateRun.rowLabels)
    })
  })

  describe('running state', () => {
    it('highlights the deepest running test while nothing has been selected', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(rowUids(explorer, SELECTED_ROW)).toEqual([
        mixedStateRun.running.uid
      ])
    })

    it('renders a stop control on the running row', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      const row = rowByUid(explorer, mixedStateRun.running.uid)
      expect(shadowAll(row, STOP_BUTTON)).toHaveLength(1)
      expect(shadowAll(row, RUN_BUTTON)).toHaveLength(0)
    })

    it('offers a preserve-and-rerun control only on the failed row', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(
        shadowAll(rowByUid(explorer, mixedStateRun.failing.uid), RERUN_BUTTON)
      ).toHaveLength(1)
      expect(
        shadowAll(rowByUid(explorer, mixedStateRun.passing.uid), RERUN_BUTTON)
      ).toHaveLength(0)
    })

    it('moves the highlight to a row that is clicked', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      shadow(
        rowByUid(explorer, mixedStateRun.passing.uid),
        ROW_LABEL_BUTTON
      )?.click()
      await settle(explorer)

      expect(rowUids(explorer, SELECTED_ROW)).toEqual([
        mixedStateRun.passing.uid
      ])
    })

    // The highlight follows the run on its own; reflowing a name must not, or a
    // row nobody clicked grows — and a different one as the run moves on.
    it('reflows no name while the highlight tracks the running test', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(rowUids(explorer, REVEALED_ROW)).toEqual([])
    })
  })

  describe('reveal', () => {
    it('reflows the name of the row that is clicked', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      shadow(
        rowByUid(explorer, mixedStateRun.passing.uid),
        ROW_LABEL_BUTTON
      )?.click()
      await settle(explorer)

      expect(rowUids(explorer, REVEALED_ROW)).toEqual([
        mixedStateRun.passing.uid
      ])
    })

    // One name at a time: every row the user had ever clicked used to stay
    // wrapped, which is the ragged tree the single-line rows were meant to fix.
    it('folds the previous name when another row is clicked', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      shadow(
        rowByUid(explorer, mixedStateRun.passing.uid),
        ROW_LABEL_BUTTON
      )?.click()
      await settle(explorer)
      shadow(
        rowByUid(explorer, mixedStateRun.failing.uid),
        ROW_LABEL_BUTTON
      )?.click()
      await settle(explorer)

      expect(rowUids(explorer, REVEALED_ROW)).toEqual([
        mixedStateRun.failing.uid
      ])
    })

    it('folds a reflowed name when its own row is clicked again', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      shadow(
        rowByUid(explorer, mixedStateRun.passing.uid),
        ROW_LABEL_BUTTON
      )?.click()
      await settle(explorer)
      shadow(
        rowByUid(explorer, mixedStateRun.passing.uid),
        ROW_LABEL_BUTTON
      )?.click()
      await settle(explorer)

      expect(rowUids(explorer, REVEALED_ROW)).toEqual([])
    })
  })

  it('brings the test that comes on screen by itself into view', async () => {
    const tests = Array.from({ length: 60 }, (_, at) =>
      testFragment(`row-${at}`, `row ${at}`, { state: 'running' })
    )
    const explorer = await mountExplorer(
      suiteRegistry(suiteFragment('long', 'Long', { tests })),
      mochaMetadata
    )
    const last = shadow(rowByUid(explorer, 'row-59'), ROW_LABEL_BUTTON)!
    const group = shadow(explorer, `${GROUP}:not([slot])`)!
    group.style.height = '300px'
    const inView = () =>
      last.getBoundingClientRect().bottom <=
      group.getBoundingClientRect().bottom + 1
    expect(inView()).toBe(false)
    window.dispatchEvent(
      new CustomEvent(REVEAL_TEST_EVENT, { detail: { uid: 'row-59' } })
    )
    await browser.waitUntil(inView)
  })

  it('marks the tests that passed only when they ran again, and lists only those', async () => {
    const explorer = await mountExplorer(
      suiteRegistry(
        suiteFragment('Cart', 'Cart', {
          tests: [
            testFragment('adds', 'adds', { state: 'passed', retried: true }),
            testFragment('pays', 'pays', { state: 'passed' })
          ]
        })
      )
    )
    const marks = () =>
      ['adds', 'pays'].map(
        (uid) =>
          shadowAll(rowByUid(explorer, uid), 'icon-lucide-rotate-ccw').length
      )
    expect(marks()).toEqual([1, 0])
    expect(shadow(rowByUid(explorer, 'adds'), ROW_LABEL_BUTTON)!.title).toBe(
      'Failed first, then passed when it ran again'
    )
    applyStatus('retried')
    await settle(explorer)
    expect(rowUids(explorer, TEST_ROW)).toEqual(['adds'])
    applyStatus(null)
  })

  it('opens what a test is folded away in only when someone asked for it', async () => {
    const explorer = await mountExplorer(mixedStateRun.registry)
    const parent = rowByUid(explorer, mixedStateRun.suite.uid)
    const reveal = async (open?: boolean) => {
      window.dispatchEvent(
        new CustomEvent(REVEAL_TEST_EVENT, {
          detail: { uid: mixedStateRun.passing.uid, open }
        })
      )
      await settle(explorer)
      return parent.hasAttribute('is-collapsed')
    }
    parent.toggleAttribute('is-collapsed', true)
    expect(await reveal()).toBe(true)
    expect(await reveal(true)).toBe(false)
  })

  describe('header controls', () => {
    it('posts a run request for the whole tree', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      shadow(explorer, RUN_ALL_BUTTON)?.click()

      expect(requests).toHaveLength(1)
      expect(requests[0]?.url).toBe(TESTS_API.run)
      expect(requests[0]?.body).toEqual({
        uid: '*',
        entryType: 'suite',
        runAll: true,
        framework: mochaRunnerOptions.framework,
        configFile: mochaRunnerOptions.configFilePath,
        rerunCommand: mochaRunnerOptions.rerunCommand,
        launchCommand: mochaRunnerOptions.launchCommand,
        parallel: DEFAULT_PARALLEL,
        groups: expect.any(Array)
      })
    })

    it('clears the execution data before running the whole tree', async () => {
      recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      const received = await capture<{ uid?: string; entryType?: string }>(
        explorer,
        'clear-execution-data',
        () => shadow(explorer, RUN_ALL_BUTTON)?.click()
      )

      expect(received).toHaveLength(1)
      expect(received[0]?.detail).toEqual({ uid: '*', entryType: 'suite' })
    })

    it('shares out the suites the tree held before it was cleared', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )
      explorer.addEventListener('clear-execution-data', () => {
        explorer.suites = []
      })

      shadow(explorer, RUN_ALL_BUTTON)?.click()

      expect(requests[0]?.body).toMatchObject({
        groups: [[{ entryType: 'suite', specFile: SPEC_FILE }]]
      })
    })

    it('posts a stop request for the active run', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      shadow(explorer, STOP_ALL_BUTTON)?.click()

      expect(requests).toHaveLength(1)
      expect(requests[0]?.url).toBe(TESTS_API.stop)
      expect(requests[0]?.body).toEqual({})
    })

    it('disables the run control for a runner that cannot run everything', async () => {
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        noRunAllMetadata
      )

      const run = shadow<HTMLButtonElement>(explorer, RUN_ALL_BUTTON)
      expect(run?.disabled).toBe(true)
      expect(run?.classList.contains('cursor-not-allowed')).toBe(true)
    })

    it('still stops the run for a runner that cannot run everything', async () => {
      // Launching and stopping are separate concerns: /api/tests/stop takes no
      // body and kills whatever the backend spawned, so a run whose runner has
      // no run-everything entry point must still be stoppable from here.
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        noRunAllMetadata
      )

      const stop = shadow<HTMLButtonElement>(explorer, STOP_ALL_BUTTON)
      expect(stop?.disabled).toBe(false)
      expect(stop?.classList.contains('cursor-not-allowed')).toBe(false)

      stop?.click()
      await flush()

      expect(requests.map((request) => request.url)).toEqual([TESTS_API.stop])
    })

    it('sends nothing when the disabled run control is clicked', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        noRunAllMetadata
      )
      const run = shadow<HTMLButtonElement>(explorer, RUN_ALL_BUTTON)
      expect(run?.disabled).toBe(true)

      const logs = await capture<string>(window, 'app-logs', () => run?.click())

      expect(requests).toHaveLength(0)
      expect(logs).toHaveLength(0)

      // Positive control in the same mount: the neighbouring stop control does
      // reach the backend, so the empty list above is this button being disabled
      // rather than a recorder that never saw a request. (`click()` returns early
      // on a disabled form control, so the assertion that really guards the gate
      // is `run.disabled` — the sibling spec at 'refuses a run-all that reaches
      // the handler' drives the handler directly.)
      shadow(explorer, STOP_ALL_BUTTON)?.click()
      await flush()

      expect(requests.map((request) => request.url)).toEqual([TESTS_API.stop])
    })

    // The disabled attribute is not the gate: a programmatic dispatch, a
    // keyboard binding or a toolbar refactor all enter the handler without a
    // real click. `#runAllSuites` used to guard on `canRunSuites`, which such
    // a runner has, so the POST went through; it now guards on the same
    // `canRunAll` the button is rendered from.
    it('refuses a run-all that reaches the handler without a real click, and says why', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        noRunAllMetadata
      )

      const logs = await capture<string>(window, 'app-logs', () =>
        shadow(explorer, RUN_ALL_BUTTON)?.dispatchEvent(new MouseEvent('click'))
      )

      expect(logs.map((log) => log.detail)).toEqual([RUN_ALL_REASON])
      expect(requests).toHaveLength(0)
    })

    // The second path to the same POST: `#handleTestRun` derives `runAll` from
    // the uid, so a run event naming the whole tree has to be judged against
    // `canRunAll` too — its `entryType` alone would pick `canRunSuites`.
    it('refuses a run-all that arrives as a run event', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        noRunAllMetadata
      )
      const detail: TestRunDetail = { uid: '*', entryType: 'suite' }

      const logs = await capture<string>(window, 'app-logs', () =>
        explorer.dispatchEvent(
          new CustomEvent<TestRunDetail>('app-test-run', { detail })
        )
      )

      expect(logs.map((log) => log.detail)).toEqual([RUN_ALL_REASON])
      expect(requests).toHaveLength(0)
    })

    it('explains the refusal in the run control tooltip, and only then', async () => {
      const refusing = await mountExplorer(
        mixedStateRun.registry,
        noRunAllMetadata
      )
      const running = await mountExplorer(mixedStateRun.registry, mochaMetadata)

      expect(shadow(refusing, RUN_ALL_BUTTON)?.getAttribute('title')).toBe(
        RUN_ALL_REASON
      )
      expect(shadow(running, RUN_ALL_BUTTON)?.getAttribute('title')).toBe(
        'Run all'
      )
    })

    // Cucumber cannot launch a single test but CAN run everything, so the
    // refusal keys on `canRunAll` alone — no capability was withdrawn from a
    // runner that has the whole-tree entry point.
    it('still runs the whole tree for a runner that cannot run a single test', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        cucumberMetadata
      )

      const run = shadow<HTMLButtonElement>(explorer, RUN_ALL_BUTTON)
      expect(run?.disabled).toBe(false)

      const logs = await capture<string>(window, 'app-logs', () => run?.click())

      expect(logs).toHaveLength(0)
      expect(requests.map((request) => request.url)).toEqual([TESTS_API.run])
      expect(requests[0]?.body).toMatchObject({ uid: '*', runAll: true })
    })

    it('offers to collapse a freshly rendered tree, which shows its children', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)

      expect(childrenHidden(rowByUid(explorer, mixedStateRun.suite.uid))).toBe(
        false
      )
      expect(shadowAll(explorer, COLLAPSE_ALL_ICON)).toHaveLength(1)
      expect(shadowAll(explorer, EXPAND_ALL_ICON)).toHaveLength(0)
    })

    it('hides every row of children from the header control', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)
      const root = rowByUid(explorer, mixedStateRun.suite.uid)

      shadow(explorer, COLLAPSE_ALL_ICON)?.click()
      await settleTree(explorer)

      expect(childrenHidden(root)).toBe(true)
      expect(shadowAll(explorer, EXPAND_ALL_ICON)).toHaveLength(1)
      expect(shadowAll(explorer, COLLAPSE_ALL_ICON)).toHaveLength(0)
    })

    it('shows every row of children again from the header control', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)
      const root = rowByUid(explorer, mixedStateRun.suite.uid)

      shadow(explorer, COLLAPSE_ALL_ICON)?.click()
      await settleTree(explorer)
      shadow(explorer, EXPAND_ALL_ICON)?.click()
      await settleTree(explorer)

      expect(childrenHidden(root)).toBe(false)
      expect(shadowAll(explorer, COLLAPSE_ALL_ICON)).toHaveLength(1)
      expect(shadowAll(explorer, EXPAND_ALL_ICON)).toHaveLength(0)
    })

    it('switches the header control back to collapse-all once a row is expanded by hand', async () => {
      const explorer = await mountExplorer(mixedStateRun.registry)
      const root = rowByUid(explorer, mixedStateRun.suite.uid)

      shadow(explorer, COLLAPSE_ALL_ICON)?.click()
      await settleTree(explorer)
      expect(shadowAll(explorer, EXPAND_ALL_ICON)).toHaveLength(1)

      shadow(root, CHEVRON_BUTTON)?.click()
      await settleTree(explorer)

      expect(childrenHidden(root)).toBe(false)
      expect(shadowAll(explorer, COLLAPSE_ALL_ICON)).toHaveLength(1)
      expect(shadowAll(explorer, EXPAND_ALL_ICON)).toHaveLength(0)
    })
  })

  describe('row controls', () => {
    it('posts a run request for the row that asked to run', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      shadow(rowByUid(explorer, mixedStateRun.failing.uid), RUN_BUTTON)?.click()

      expect(requests).toHaveLength(1)
      expect(requests[0]?.url).toBe(TESTS_API.run)
      expect(requests[0]?.body.uid).toBe(mixedStateRun.failing.uid)
      expect(requests[0]?.body.entryType).toBe('test')
      expect(requests[0]?.body.specFile).toBe(SPEC_FILE)
      expect(requests[0]?.body.runAll).toBe(false)
      expect(requests[0]?.body.framework).toBe(mochaRunnerOptions.framework)
      expect(requests[0]?.body.preserveBaseline).toBe(false)
    })

    // A suite whose tests are still running renders a stop control instead of a
    // run control, so the run path needs a settled suite.
    it('posts a run request for a whole suite row', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        suiteRegistry(profileSuite),
        mochaMetadata
      )

      shadow(rowByUid(explorer, profileSuite.uid), RUN_BUTTON)?.click()

      expect(requests).toHaveLength(1)
      expect(requests[0]?.url).toBe(TESTS_API.run)
      expect(requests[0]?.body.uid).toBe(profileSuite.uid)
      expect(requests[0]?.body.entryType).toBe('suite')
      expect(requests[0]?.body.runAll).toBe(false)
    })

    it('clears the execution data for the row before rerunning it', async () => {
      recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      const received = await capture<{ uid?: string; entryType?: string }>(
        explorer,
        'clear-execution-data',
        () =>
          shadow(
            rowByUid(explorer, mixedStateRun.failing.uid),
            RUN_BUTTON
          )?.click()
      )

      expect(received).toHaveLength(1)
      expect(received[0]?.detail).toEqual({
        uid: mixedStateRun.failing.uid,
        entryType: 'test'
      })
    })

    it('posts a stop request from the running row', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      shadow(
        rowByUid(explorer, mixedStateRun.running.uid),
        STOP_BUTTON
      )?.click()

      expect(requests).toHaveLength(1)
      expect(requests[0]?.url).toBe(TESTS_API.stop)
      expect(requests[0]?.body).toEqual({})
    })

    it('preserves the current run before rerunning a failed row', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      shadow(
        rowByUid(explorer, mixedStateRun.failing.uid),
        RERUN_BUTTON
      )?.click()
      await flush()

      expect(requests.map((request) => request.url)).toEqual([
        BASELINE_API.preserve,
        TESTS_API.run
      ])
      expect(requests[0]?.body).toEqual({
        testUid: mixedStateRun.failing.uid,
        scope: 'test'
      })
      expect(requests[1]?.body.preserveBaseline).toBe(true)
      expect(requests[1]?.body.replayFrom).toBe(mixedStateRun.failing.uid)
    })

    it('selects the preserved test and asks for Compare once it is preserved', async () => {
      recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )
      const selected: string[] = []
      const onSelect = (event: Event) =>
        selected.push((event as CustomEvent<string>).detail)
      document.addEventListener('app-test-select', onSelect)

      try {
        const opened = await capture<{
          label: string
          whenMounted: boolean
          key: string
        }>(window, OPEN_DOCK_TAB_EVENT, () =>
          shadow(
            rowByUid(explorer, mixedStateRun.failing.uid),
            RERUN_BUTTON
          )?.click()
        )

        expect(selected).toEqual([mixedStateRun.failing.uid])
        expect(opened.map((event) => event.detail)).toEqual([
          {
            label: 'Compare',
            whenMounted: true,
            key: mixedStateRun.failing.uid
          }
        ])
      } finally {
        document.removeEventListener('app-test-select', onSelect)
      }
    })

    it('opens no Compare when the preserve fails', async () => {
      recordBackend({ failing: true })
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      // Listening from before the click, so a request at any point of the failed preserve counts.
      const opened: Event[] = []
      const onOpen = (event: Event) => opened.push(event)
      window.addEventListener(OPEN_DOCK_TAB_EVENT, onOpen)
      try {
        const logs = await capture<string>(window, 'app-logs', () =>
          shadow(
            rowByUid(explorer, mixedStateRun.failing.uid),
            RERUN_BUTTON
          )?.click()
        )
        await flush()

        expect(logs).toHaveLength(1)
        expect(opened).toEqual([])
      } finally {
        window.removeEventListener(OPEN_DOCK_TAB_EVENT, onOpen)
      }
    })

    it("reruns live when the test's last rerun against its baseline was Compare's Rerun live", async () => {
      const requests = recordBackend()
      const lastRerunLive = new Map([
        [
          mixedStateRun.failing.uid,
          { networkReplayed: false } as unknown as PreservedAttempt
        ]
      ])
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata,
        lastRerunLive
      )

      shadow(
        rowByUid(explorer, mixedStateRun.failing.uid),
        RERUN_BUTTON
      )?.click()
      await flush()

      expect(requests.map((request) => request.url)).toEqual([
        BASELINE_API.preserve,
        TESTS_API.run
      ])
      expect(requests[1]?.body.preserveBaseline).toBe(true)
      expect(requests[1]?.body.replayFrom).toBeUndefined()
    })

    it('reruns live, and says why, when the failure recorded nothing this browser can replay', async () => {
      const requests = recordBackend({ respond: refuseReplays })
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      const logs = await capture<string>(window, 'app-logs', () =>
        shadow(
          rowByUid(explorer, mixedStateRun.failing.uid),
          RERUN_BUTTON
        )?.click()
      )
      await flush()

      expect(requests.map((request) => request.url)).toEqual([
        BASELINE_API.preserve,
        TESTS_API.run,
        TESTS_API.run
      ])
      expect(requests[2]?.body.replayFrom).toBeUndefined()
      expect(requests[2]?.body.preserveBaseline).toBe(true)
      expect(logs[0]?.detail).toBe(
        `${NOTHING_TO_REPLAY} This rerun reaches the live server instead.`
      )
    })

    it('keeps the number of the save that asked, so two dashboards start one live rerun', async () => {
      const requests = recordBackend({ respond: refuseReplays })
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )
      const { uid } = mixedStateRun.failing

      explorer.dispatchEvent(
        new CustomEvent('app-test-run', {
          detail: {
            uid,
            entryType: 'test',
            replayFrom: uid,
            liveIfNothingToReplay: true,
            save: 4
          }
        })
      )
      await flush()
      await flush()

      expect(requests.map(({ body }) => [body.replayFrom, body.save])).toEqual([
        [uid, 4],
        [undefined, 4]
      ])
    })

    it('does not turn an asked-for replay into a live rerun', async () => {
      const requests = recordBackend({ respond: refuseReplays })
      await mountExplorer(mixedStateRun.registry, mochaMetadata)

      const logs = await capture<string>(window, 'app-logs', () =>
        requestBaselineRerun({
          testUid: mixedStateRun.failing.uid,
          replay: true
        })
      )
      await flush()

      expect(requests.map((request) => request.url)).toEqual([TESTS_API.run])
      expect(logs[0]?.detail).toBe(
        `${NOTHING_TO_REPLAY} Nothing was rerun; Rerun live runs it against the server.`
      )
    })

    it('launches the test Compare asked for with its run fields, keeping its baseline', async () => {
      const requests = recordBackend()
      await mountExplorer(mixedStateRun.registry, mochaMetadata)

      requestBaselineRerun({ testUid: mixedStateRun.failing.uid, replay: true })
      await flush()
      requestBaselineRerun({
        testUid: mixedStateRun.failing.uid,
        replay: false
      })
      await flush()

      expect(requests.map((request) => request.url)).toEqual([
        TESTS_API.run,
        TESTS_API.run
      ])
      for (const { body } of requests) {
        expect(body.uid).toBe(mixedStateRun.failing.uid)
        expect(body.entryType).toBe('test')
        expect(body.specFile).toBe(SPEC_FILE)
        expect(body.runAll).toBe(false)
        expect(body.framework).toBe(mochaRunnerOptions.framework)
        expect(body.preserveBaseline).toBe(true)
      }
      expect(requests[0]?.body.replayFrom).toBe(mixedStateRun.failing.uid)
      expect(requests[1]?.body.replayFrom).toBeUndefined()
    })

    it('leaves the execution data alone when a replay Compare asked for is refused', async () => {
      recordBackend({ respond: refuseReplays })
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      const cleared = await capture(explorer, 'clear-execution-data', () =>
        requestBaselineRerun({
          testUid: mixedStateRun.failing.uid,
          replay: true
        })
      )

      expect(cleared).toHaveLength(0)
    })

    it('clears the execution data when Compare asks for a live rerun', async () => {
      recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      const cleared = await capture<{ uid?: string }>(
        explorer,
        'clear-execution-data',
        () =>
          requestBaselineRerun({
            testUid: mixedStateRun.failing.uid,
            replay: false
          })
      )

      expect(cleared.map((event) => event.detail.uid)).toEqual([
        mixedStateRun.failing.uid
      ])
    })

    it('skips the rerun when preserving the baseline fails', async () => {
      const requests = recordBackend({ failing: true })
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        mochaMetadata
      )

      const logs = await capture<string>(window, 'app-logs', () =>
        shadow(
          rowByUid(explorer, mixedStateRun.failing.uid),
          RERUN_BUTTON
        )?.click()
      )

      expect(requests.map((request) => request.url)).toEqual([
        BASELINE_API.preserve
      ])
      expect(logs[0]?.detail).toBe(
        'Failed to preserve baseline: runner unavailable'
      )
    })
  })

  describe('runner capabilities', () => {
    it('disables the run control on a test row for a runner that cannot run one', async () => {
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        cucumberMetadata
      )

      const button = shadow<HTMLButtonElement>(
        rowByUid(explorer, mixedStateRun.failing.uid),
        RUN_BUTTON
      )
      expect(button?.disabled).toBe(true)
      expect(button?.getAttribute('title')).toBe(CUCUMBER_REASON)
    })

    it('leaves the suite row runnable for a runner that can only run suites', async () => {
      const explorer = await mountExplorer(
        suiteRegistry(profileSuite),
        cucumberMetadata
      )

      const button = shadow<HTMLButtonElement>(
        rowByUid(explorer, profileSuite.uid),
        RUN_BUTTON
      )
      expect(button?.disabled).toBe(false)
      expect(button?.getAttribute('title')).toBe('Run this entry')
    })

    // Cucumber cannot launch a single test, so the run control is withheld —
    // but the step is already running, and stopping is not a launch capability.
    it('keeps a running test row stoppable when single tests cannot be run', async () => {
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        cucumberMetadata
      )

      const row = rowByUid(explorer, mixedStateRun.running.uid)
      expect(shadowAll(row, STOP_BUTTON)).toHaveLength(1)
      expect(shadowAll(row, RUN_BUTTON)).toHaveLength(0)
    })

    it('refuses a run request for a single test and says why', async () => {
      const requests = recordBackend()
      const explorer = await mountExplorer(
        mixedStateRun.registry,
        cucumberMetadata
      )
      const detail: TestRunDetail = {
        uid: mixedStateRun.failing.uid,
        entryType: 'test'
      }

      const logs = await capture<string>(window, 'app-logs', () =>
        explorer.dispatchEvent(
          new CustomEvent<TestRunDetail>('app-test-run', { detail })
        )
      )

      expect(logs.map((log) => log.detail)).toEqual([CUCUMBER_REASON])
      expect(requests).toHaveLength(0)
    })
  })
})
