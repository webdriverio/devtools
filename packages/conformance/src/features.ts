// Every user-facing feature and what each adapter does with it; see CONTRIBUTING.md "Adding a feature".

import {
  ACTION_RULES,
  ADAPTER_TESTS,
  DOM_RULES,
  FAILED_TEST_RULES,
  MASKING_RULES,
  NETWORK_RULES,
  allCovered,
  allTested,
  byHand,
  covered,
  NEEDS_APPIUM_WEB,
  NEEDS_IOS,
  onAndroid,
  partial,
  tested,
  unsupported
} from './capability-helpers.js'
import { RULES } from './constants.js'
import * as REASONS from './capability-reasons.js'
import type { Feature } from './types.js'

const WDIO = ADAPTER_TESTS['devtools-service']
const SELENIUM = ADAPTER_TESTS['selenium-devtools']
const NIGHTWATCH = ADAPTER_TESTS['nightwatch-devtools']
const PYTHON = ADAPTER_TESTS['selenium-devtools-py']
const NO_STEP_RERUN = partial(
  REASONS.NO_CUCUMBER_STEP_RERUN,
  'no Cucumber step rerun'
)

export const FEATURES = [
  {
    id: 'trace-mode',
    name: 'Trace mode + `show-trace` player',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}trace-action-capture.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}trace-granularity.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}traceSlices.test.ts`),
      'selenium-devtools-py': covered(`${PYTHON}test_trace_export.py`)
    }
  },
  {
    id: 'telemetry-mode',
    name: 'Telemetry mode (artifacts manifest only, for OpenTelemetry export)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}trace-granularity.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}telemetry-mode.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}telemetryMode.test.ts`),
      'selenium-devtools-py': unsupported(
        'The Python adapter writes no artifacts manifest, so it has no telemetry mode.'
      )
    }
  },
  {
    id: 'dom-time-travel',
    name: 'DOM time-travel (mutation capture)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': tested(DOM_RULES),
      'selenium-devtools': partial(REASONS.WITHOUT_BIDI_ANCHOR, 'with BiDi'),
      'nightwatch-devtools': partial(REASONS.WITHOUT_BIDI_ANCHOR, 'with BiDi'),
      'selenium-devtools-py': tested(DOM_RULES)
    }
  },
  {
    id: 'network-requests',
    name: 'Network requests (browser sessions)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': tested(NETWORK_RULES),
      'selenium-devtools': partial(REASONS.WITHOUT_BIDI_DRAIN, 'with BiDi'),
      'nightwatch-devtools': partial(
        "Without BiDi (`bidi: true`) or Chrome's performance log (`goog:loggingPrefs`), a page the test leaves within tens of milliseconds is never drained, so its requests are not listed.",
        'with BiDi'
      ),
      'selenium-devtools-py': tested(NETWORK_RULES)
    }
  },
  {
    id: 'page-resources',
    name: 'Stylesheets and fonts stored in the trace (`traceResources`, browser sessions)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}session.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}session.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}session.test.ts`),
      'selenium-devtools-py': covered(`${PYTHON}test_page_resources.py`)
    }
  },
  {
    id: 'filmstrip',
    name: 'Screencast (`filmstrip` / video)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(
        `${WDIO}screencast.test.ts`,
        'Chrome streams over CDP; other browsers poll.'
      ),
      'selenium-devtools': covered(
        `${SELENIUM}screencast.test.ts`,
        REASONS.SELENIUM_JS_FILMSTRIP
      ),
      'nightwatch-devtools': partial(
        'Nightwatch exposes no stable CDP handle, so frames come from a `takeScreenshot` poll every 200 ms.',
        'polling only'
      ),
      'selenium-devtools-py': covered(
        `${PYTHON}test_cdp_screencast.py`,
        'Chromium streams over CDP; other browsers take a frame per page-changing command, plus wait polls and reads at most every 200 ms.'
      )
    }
  },
  {
    id: 'per-test-granularity',
    name: "Per-test granularity (`traceGranularity: 'test'`)",
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}trace-granularity.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}trace-granularity.test.ts`),
      'nightwatch-devtools': partial(REASONS.NIGHTWATCH_ONE_SLICE_PER_MODULE),
      // The Python adapter ships no Node; the backend slices its run per test.
      'selenium-devtools-py': covered(
        'packages/backend/tests/trace-slice.test.ts'
      )
    }
  },
  {
    id: 'retry-retention',
    name: 'Retry-aware retention (`tracePolicy`)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}trace-granularity.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}attempt-capture.test.ts`),
      'nightwatch-devtools': partial(
        'For `describe/it` and exports-object tests, `--retries` reruns a testcase internally without firing the per-test hooks again, so the other policies behave like `retain-on-failure`; Cucumber scenarios record every attempt.',
        '`retain-on-failure` only'
      ),
      'selenium-devtools-py': partial(
        'Nothing the Python adapter sends carries an attempt number, so the retry-aware policies behave like `retain-on-failure`.',
        '`retain-on-failure` only'
      )
    }
  },
  {
    id: 'per-test-artifacts',
    name: 'Per-test `screenshot` / `video`, attached to Allure',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}screencast-lifecycle.test.ts`),
      'selenium-devtools': byHand(REASONS.SELENIUM_ARTIFACTS_BY_HAND),
      'nightwatch-devtools': partial(
        'Nightwatch has no live Allure attach API, so per-test screenshots and videos are written to disk and listed in the manifest but not attached.',
        'produce-only'
      ),
      'selenium-devtools-py': unsupported(REASONS.PYTHON_NO_ARTIFACT_OPTIONS)
    }
  },
  {
    id: 'cucumber-nesting',
    name: 'Cucumber Feature→Scenario→Step nesting',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': partial(
        'The service records no feature ancestry for a scenario, so the trace nests Scenario→Step.',
        'Scenario→Step'
      ),
      'selenium-devtools': covered(`${SELENIUM}index.test.ts`),
      'nightwatch-devtools': partial(
        'Nightwatch steps are not stamped as nested groups, so the trace nests Feature→Scenario.',
        'Feature→Scenario'
      ),
      'selenium-devtools-py': unsupported(REASONS.PYTHON_NO_GHERKIN_GROUPS)
    }
  },
  {
    id: 'assertion-capture',
    name: 'Assertion capture (`captureAssertions`)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}assert-capture.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}expect-capture.test.ts`),
      'nightwatch-devtools': partial(
        "`assert.*`, `verify.*` and `node:assert` rows pass and fail; Nightwatch's `expect` API produces no rows.",
        'no `expect`'
      ),
      'selenium-devtools-py': covered(`${PYTHON}test_assertions.py`)
    }
  },
  {
    id: 'auto-bidi',
    name: 'BiDi console / network capture',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': byHand(
        'No test covers the service attaching BiDi by itself; check by hand with `pnpm demo:wdio`.',
        'Attached by itself when the session supports BiDi.'
      ),
      'selenium-devtools': byHand(
        'No test covers `webSocketUrl` being set on the Builder and BiDi attached; check by hand with `pnpm demo:selenium`.',
        'Attached by itself when the session supports BiDi.'
      ),
      'nightwatch-devtools': partial(REASONS.NIGHTWATCH_BIDI_OPT_IN, 'opt-in'),
      'selenium-devtools-py': covered(
        `${PYTHON}test_instrumentation.py`,
        'Attached by itself when the session supports BiDi.'
      )
    }
  },
  {
    id: 'page-bodies',
    name: "Page loads' and form submits' HTML in the Network tab (WebDriver BiDi)",
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': tested([RULES.pageHtmlKept]),
      'selenium-devtools': tested([RULES.pageHtmlKept]),
      'nightwatch-devtools': partial(REASONS.NIGHTWATCH_BIDI_OPT_IN, 'opt-in'),
      'selenium-devtools-py': tested([RULES.pageHtmlKept])
    }
  },
  {
    id: 'a11y-overlay',
    name: 'A11y tab + pick-locator overlay (trace player)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}action-snapshot.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}action-snapshot.test.ts`),
      'nightwatch-devtools': covered(
        `${NIGHTWATCH}actionSnapshotDialect.test.ts`
      ),
      'selenium-devtools-py': covered(`${PYTHON}test_a11y_elements.py`)
    }
  },
  {
    id: 'transcript',
    name: 'Transcript + Copy-for-LLM (trace player)',
    tables: ['readme-trace', 'cross-framework'],
    cells: allCovered('packages/trace/tests/trace-transcript.test.ts')
  },
  {
    id: 'agent-trace-queries',
    name: 'Trace queries for coding agents (`@wdio/mcp` trace tools, `@wdio/devtools-trace-query`)',
    tables: ['readme-trace', 'cross-framework'],
    cells: allCovered('packages/trace-query/tests/fixture-queries.test.ts')
  },
  {
    id: 'trace-summary-cli',
    name: 'Failed-test summary for CI without an AI (`wdio-trace-summary`)',
    tables: ['readme-trace', 'cross-framework'],
    cells: allCovered('packages/trace-query/tests/trace-summary-cli.test.ts')
  },
  {
    id: 'html-report',
    name: 'Traces and player in one HTML file (`show-trace --html`)',
    tables: ['readme-trace', 'cross-framework'],
    cells: allCovered('packages/backend/tests/trace-report.test.ts')
  },
  {
    id: 'input-masking',
    name: 'Typed passwords and credential headers masked and redacted (`maskInputs`, `maskSelectors`, `secrets`)',
    tables: ['readme-trace', 'cross-framework'],
    cells: allTested(MASKING_RULES)
  },
  {
    id: 'actions-list',
    name: 'One row per command in the Actions list',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allTested(ACTION_RULES)
  },
  {
    id: 'wait-rows',
    name: 'Waits show as one row with what they issued nested under it',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      ...allTested([RULES.waitParentsItsRows]),
      'nightwatch-devtools': partial(
        'A `waitUntil` row holds the commands its condition issued; a `waitForElement*` row has nothing under it, because Nightwatch polls for the element through its own transport rather than `browser`.',
        'no element-wait polls'
      )
    }
  },
  {
    id: 'running-rows',
    name: 'Slow commands show while they run',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}wait-rows.test.ts`),
      'selenium-devtools': partial(REASONS.RUNNING_WAITS_ONLY, 'waits only'),
      'nightwatch-devtools': partial(REASONS.RUNNING_WAITS_ONLY, 'waits only'),
      'selenium-devtools-py': partial(REASONS.RUNNING_WAITS_ONLY, 'waits only')
    }
  },
  {
    id: 'command-screenshots',
    name: 'Screenshot on every command row',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}session.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}teardown-settle.test.ts`),
      'nightwatch-devtools': byHand(REASONS.NIGHTWATCH_ROW_SCREENSHOT_BY_HAND),
      'selenium-devtools-py': covered(`${PYTHON}test_instrumentation.py`)
    }
  },
  {
    id: 'console-logs',
    name: 'Browser console logs',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}session.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}session.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}session.test.ts`),
      'selenium-devtools-py': covered(`${PYTHON}test_bidi.py`)
    }
  },
  {
    id: 'source-tab',
    name: 'Source tab opens the test line that ran the command',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allTested([RULES.callSiteInScenario])
  },
  {
    id: 'metadata-tab',
    name: 'Metadata tab (session, capabilities, device)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}session-metadata.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}driverMetadata.test.ts`),
      'nightwatch-devtools': byHand(REASONS.NIGHTWATCH_METADATA_BY_HAND),
      'selenium-devtools-py': covered(`${PYTHON}test_instrumentation.py`)
    }
  },
  {
    id: 'performance-timings',
    name: 'Performance timings on navigation rows',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allTested([RULES.navigationTimings])
  },
  {
    id: 'failure-cause',
    name: 'Likely cause beside a failed command, from what the run recorded (no AI)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/shared/tests/failure-clue-elements.test.ts')
  },
  {
    id: 'run-search',
    name: 'Search over actions, tests, requests and console (`Cmd`/`Ctrl` + `K`)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/app/tests/search-items.test.ts')
  },
  {
    id: 'studio',
    name: 'The page between the tests and the panels, with playback under it, live and in the trace player',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/app/tests/studio-story.test.ts')
  },
  {
    id: 'selector-tester',
    name: 'Selector tester on the replayed page',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/shared/tests/selector-query.test.ts')
  },
  {
    id: 'network-export',
    name: 'Copy a request as cURL or `fetch`, download requests as HAR',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/shared/tests/network-har.test.ts')
  },
  {
    id: 'failed-command-errors',
    name: "Failed command in the Errors tab, with the browser's message",
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allTested(FAILED_TEST_RULES)
  },
  {
    id: 'errors-open-on-failure',
    name: 'Errors tab opens by itself when a test fails',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/app/tests/failure-watch.test.ts')
  },
  {
    id: 'parallel-runs',
    name: 'Parallel workers in one dashboard',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered('packages/app/tests/live-follow.test.ts'),
      'selenium-devtools': covered(
        `${SELENIUM}shared-dashboard.test.ts`,
        'With Mocha or Cucumber `--parallel`, and with Jest and Vitest workers.'
      ),
      'nightwatch-devtools': covered(
        `${NIGHTWATCH}testWorkers.test.ts`,
        'With `test_workers` or Cucumber `--parallel`.'
      ),
      'selenium-devtools-py': covered(
        `${PYTHON}test_xdist_dashboard.py`,
        'With `pytest -n` (pytest-xdist).'
      )
    }
  },
  {
    id: 'run-controls',
    name: 'Run, Rerun and Run all from the dashboard',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': NO_STEP_RERUN,
      'selenium-devtools': NO_STEP_RERUN,
      'nightwatch-devtools': NO_STEP_RERUN,
      // pytest has no Gherkin steps to rerun.
      'selenium-devtools-py': covered(`${PYTHON}test_rerun.py`)
    }
  },
  {
    id: 'parallel-reruns',
    name: 'Run the failed tests, or all, several suites at once (`parallel`)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/backend/tests/runner.test.ts')
  },
  {
    id: 'stacked-browsers',
    name: 'Each browser of a parallel run on screen, in a stack',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/app/tests/browser-windows.test.ts')
  },
  {
    id: 'on-retry',
    name: 'Tests that passed only on a rerun, counted and marked',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/app/tests/retry-watch.test.ts')
  },
  {
    id: 'watch',
    name: 'Watch: a save runs the last rerun again (`watch`)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/backend/tests/save-watcher.test.ts')
  },
  {
    id: 'preserve-rerun',
    name: 'Preserve & Rerun (compare a failed run with its rerun)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: allCovered('packages/backend/tests/preserve-across-rerun.test.ts')
  },
  {
    id: 'agent-live-run',
    name: 'An AI uses the live dashboard over MCP (`mcp: true`, `npx -y -p @wdio/devtools-backend devtools-mcp`)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      ...allCovered('packages/backend/tests/mcp-route.test.ts'),
      'nightwatch-devtools': partial(
        "A BDD test's assertion rows reach the backend when its spec file ends, since the plugin's hooks fire once per module, so an agent sees a failed assertion then rather than as it fails. Cucumber scenarios send theirs as each scenario ends.",
        'assertions at spec end (BDD)'
      )
    }
  },
  {
    id: 'warm-reruns',
    name: 'Reruns reuse an open browser session',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': partial(
        REASONS.WARM_RERUNS_SCOPE,
        'Mocha and Jasmine'
      ),
      'selenium-devtools': unsupported(REASONS.COLD_RERUNS),
      'nightwatch-devtools': unsupported(REASONS.COLD_RERUNS),
      'selenium-devtools-py': unsupported(REASONS.COLD_RERUNS)
    }
  },
  {
    id: 'replay-network',
    name: 'Replay a failed run with its recorded network responses (WebDriver BiDi)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}network-replay.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}network-replay.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}sessionRearm.test.ts`),
      'selenium-devtools-py': covered(`${PYTHON}test_network_replay.py`)
    }
  },
  {
    id: 'replay-page-loads',
    name: 'Replay answers page loads and form submits too',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      // One transport serves the three JavaScript adapters.
      'devtools-service': covered(
        'packages/core/tests/page-load-intercept.test.ts'
      ),
      'selenium-devtools': covered(
        'packages/core/tests/page-load-intercept.test.ts'
      ),
      'nightwatch-devtools': covered(
        'packages/core/tests/page-load-intercept.test.ts'
      ),
      'selenium-devtools-py': covered(`${PYTHON}test_page_load_intercept.py`)
    }
  },
  {
    id: 'replay-blocks-unrecorded',
    name: 'Replay keeps fetch and XHR requests the recording does not have from the server',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      // The intercept's matching and failing (core, Selenium's transport included) serve every JS adapter alike.
      'devtools-service': covered('packages/core/tests/network-replay.test.ts'),
      'selenium-devtools': covered(
        'packages/core/tests/network-replay.test.ts'
      ),
      'nightwatch-devtools': covered(
        'packages/core/tests/network-replay.test.ts'
      ),
      'selenium-devtools-py': covered(`${PYTHON}test_network_replay.py`)
    }
  },
  {
    id: 'record-order',
    name: 'Record the order of page events and test commands (`recordOrder`)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}order-mark.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}order-mark.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}order-mark.test.ts`),
      'selenium-devtools-py': covered(`${PYTHON}test_order_recording.py`)
    }
  },
  {
    id: 'ordered-replay',
    name: 'Replay network in the recorded order (`recordOrder`)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}ordered-replay.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}order-mark.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}order-mark.test.ts`),
      'selenium-devtools-py': covered(`${PYTHON}test_ordered_replay.py`)
    }
  },
  {
    id: 'replay-report',
    name: 'Replay network says whether it followed the recording',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}index.test.ts`),
      'selenium-devtools': byHand(REASONS.REPLAY_REPORT_SMOKE),
      'nightwatch-devtools': byHand(REASONS.REPLAY_REPORT_SMOKE),
      'selenium-devtools-py': partial(
        REASONS.PYTHON_REPLAY_REPORT_NO_PAGES,
        'no page checks'
      )
    }
  },
  {
    id: 'dashboard-window',
    name: 'Dashboard window opens by itself in live mode, and can be turned off',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': partial(
        'The service always opens the dashboard in live mode; `devtoolsCapabilities` picks its browser but cannot skip it.',
        'always opens'
      ),
      'selenium-devtools': byHand(
        'No unit test asserts the window stays shut; check by hand with `openUi: false` on the Selenium example.',
        'Turn it off with `openUi: false`.'
      ),
      'nightwatch-devtools': partial(
        'Nightwatch always opens the dashboard in live mode.',
        'always opens'
      ),
      'selenium-devtools-py': covered(
        `${PYTHON}test_lifecycle.py`,
        'Turn it off with `DEVTOOLS_OPEN=0`.'
      )
    }
  },
  {
    id: 'screenshot-switch',
    name: 'Turn off per-command screenshots (`captureScreenshots`)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': unsupported(REASONS.SERVICE_SCREENSHOT_ALWAYS),
      'selenium-devtools': byHand(REASONS.SELENIUM_SCREENSHOT_SWITCH_BY_HAND),
      'nightwatch-devtools': unsupported(REASONS.NO_SCREENSHOT_SWITCH),
      'selenium-devtools-py': unsupported(REASONS.PYTHON_NO_SCREENSHOT_SWITCH)
    }
  },
  {
    id: 'headless',
    name: 'Force the test browser headless (`headless`)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': unsupported(REASONS.NO_HEADLESS_OPTION),
      'selenium-devtools': partial(
        'The option adds `--headless=old` to `goog:chromeOptions` only, so other browsers stay headed; set their own headless capability.',
        'Chrome only'
      ),
      'nightwatch-devtools': unsupported(REASONS.NO_HEADLESS_OPTION),
      'selenium-devtools-py': unsupported(REASONS.NO_HEADLESS_OPTION)
    }
  },
  {
    id: 'safari-focus',
    name: 'Safari kept frontmost so input lands (live mode)',
    tables: ['readme-dashboard', 'cross-framework'],
    cells: {
      'devtools-service': partial(REASONS.SAFARI_FOCUS_ONCE, 'once'),
      'selenium-devtools': byHand(
        'No test covers the Safari window switch before an input; check live on desktop Safari.',
        'Brings Safari to the front before each element click, type, clear and submit.'
      ),
      'nightwatch-devtools': partial(REASONS.SAFARI_FOCUS_ONCE, 'once'),
      'selenium-devtools-py': partial(REASONS.SAFARI_FOCUS_ONCE, 'once')
    }
  },
  {
    id: 'trace-format',
    name: "Unpacked trace output (`traceFormat: 'ndjson-directory'`)",
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': byHand(REASONS.NO_TRACE_FORMAT_TEST),
      'selenium-devtools': byHand(REASONS.NO_TRACE_FORMAT_TEST),
      'nightwatch-devtools': byHand(REASONS.NO_TRACE_FORMAT_TEST),
      'selenium-devtools-py': unsupported(
        'The Python adapter has no option for it and sends no format in its export request, so the backend writes a zip.',
        'zip only'
      )
    }
  },
  {
    id: 'artifacts-manifest',
    name: 'Artifacts manifest for CI and reporters (`emitArtifactsManifest`)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': byHand(REASONS.SERVICE_MANIFEST_BY_HAND),
      'selenium-devtools': covered(`${SELENIUM}attempt-capture.test.ts`),
      'nightwatch-devtools': partial(
        'Nightwatch has no live Allure signal to turn the manifest on by itself, so it stays opt-in.',
        'opt-in'
      ),
      'selenium-devtools-py': unsupported(REASONS.PYTHON_NO_MANIFEST)
    }
  },
  {
    id: 'otel-push',
    name: 'Push artifacts manifests to OpenTelemetry at end of run (`otel`)',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}otel-push.test.ts`),
      'selenium-devtools': unsupported(REASONS.OTEL_PUSH_CLI_ONLY),
      'nightwatch-devtools': unsupported(REASONS.OTEL_PUSH_CLI_ONLY),
      'selenium-devtools-py': unsupported(REASONS.PYTHON_NO_MANIFEST)
    }
  },
  {
    id: 'trace-path-printed',
    name: 'Prints where each kept trace was written',
    tables: ['readme-trace', 'cross-framework'],
    cells: {
      'devtools-service': covered(`${WDIO}trace-granularity.test.ts`),
      'selenium-devtools': covered(
        'packages/core/tests/terminal-lines.test.ts'
      ),
      'nightwatch-devtools': covered(
        'packages/core/tests/terminal-lines.test.ts'
      ),
      'selenium-devtools-py': covered(`${PYTHON}test_trace_export.py`)
    }
  },
  {
    id: 'network-without-bidi',
    name: 'Network without BiDi (Safari, Appium mobile browsers)',
    tables: ['readme-trace', 'readme-mobile', 'cross-framework', 'mobile'],
    cells: {
      'devtools-service': partial(REASONS.NETWORK_FLOOR),
      'selenium-devtools': partial(REASONS.NETWORK_FLOOR),
      'nightwatch-devtools': partial(REASONS.NETWORK_FLOOR),
      'selenium-devtools-py': partial(REASONS.NETWORK_FLOOR)
    }
  },
  {
    id: 'mobile-browser',
    name: 'Mobile browser sessions (Chrome on Android, Safari on iOS)',
    tables: ['readme-mobile', 'mobile'],
    cells: {
      'devtools-service': covered(`${WDIO}session.test.ts`),
      'selenium-devtools': byHand(NEEDS_APPIUM_WEB('demo:selenium:mobile')),
      'nightwatch-devtools': byHand(NEEDS_APPIUM_WEB('demo:nightwatch:mobile')),
      'selenium-devtools-py': byHand(NEEDS_APPIUM_WEB('demo:python:mobile'))
    }
  },
  {
    id: 'ios',
    name: 'iOS (XCUITest): native apps and Safari',
    tables: ['readme-mobile', 'mobile'],
    cells: {
      'devtools-service': byHand(NEEDS_IOS('demo:wdio:mobile')),
      'selenium-devtools': byHand(NEEDS_IOS('demo:selenium:mobile')),
      'nightwatch-devtools': byHand(NEEDS_IOS('demo:nightwatch:mobile')),
      'selenium-devtools-py': byHand(NEEDS_IOS('demo:python:mobile'))
    }
  },
  {
    id: 'native-detected',
    name: 'Native session detected, page-side capture skipped',
    tables: ['readme-mobile', 'mobile'],
    cells: {
      'devtools-service': covered(`${WDIO}session.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}session.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}native-session.test.ts`),
      'selenium-devtools-py': covered(`${PYTHON}test_device.py`)
    }
  },
  {
    id: 'native-element-tree',
    name: 'Native app element list and accessibility tree per action (trace mode)',
    tables: ['readme-mobile', 'mobile'],
    cells: {
      'devtools-service': covered(`${WDIO}action-snapshot.test.ts`),
      'selenium-devtools': covered(`${SELENIUM}action-snapshot.test.ts`),
      'nightwatch-devtools': covered(`${NIGHTWATCH}native-session.test.ts`),
      'selenium-devtools-py': covered(`${PYTHON}test_a11y_elements.py`)
    }
  },
  {
    id: 'hybrid-webview',
    name: 'Follows a hybrid app into its webview',
    tables: ['readme-mobile', 'mobile'],
    cells: {
      'devtools-service': partial(
        "Follows `switchContext('WEBVIEW_...')`; the object form (`{ title }` / `{ url }`) and `switchAppiumContext` leave capture on the native side.",
        'string form only'
      ),
      'selenium-devtools': partial(REASONS.STARTUP_CAPS_ONLY),
      'nightwatch-devtools': partial(REASONS.STARTUP_CAPS_ONLY),
      'selenium-devtools-py': partial(REASONS.STARTUP_CAPS_ONLY)
    }
  },
  {
    id: 'native-network',
    name: 'Native app network through appium-interceptor (`appium:intercept`)',
    tables: ['readme-mobile', 'mobile'],
    cells: {
      'devtools-service': onAndroid(`${WDIO}intercepted-network.test.ts`),
      'selenium-devtools': onAndroid(`${SELENIUM}native-network.test.ts`),
      'nightwatch-devtools': onAndroid(`${NIGHTWATCH}native-session.test.ts`),
      'selenium-devtools-py': onAndroid(`${PYTHON}test_interceptor_network.py`)
    }
  }
] as const satisfies readonly Feature[]

/** Every feature id, so an option or reference to a misspelt feature fails to compile. */
export type FeatureId = (typeof FEATURES)[number]['id']
