// The reasons and labels features.ts cites, kept apart so that file stays the list of features.

export const SAFARI_FOCUS_ONCE =
  'Focuses Safari once after the session starts (live mode, local macOS); a click after another window takes the front can still be lost.'
export const NO_SCREENSHOT_SWITCH =
  'No option: every command row takes a screenshot.'
export const PYTHON_NO_SCREENSHOT_SWITCH =
  'No option: in live mode every command row takes a screenshot; in trace mode every row of a page-changing command does.'
export const NO_TRACE_FORMAT_TEST =
  "No test covers the adapter passing `traceFormat` on; check by hand with `traceFormat: 'ndjson-directory'` on the example."
export const NO_HEADLESS_OPTION =
  'No option: set headless in the browser capabilities, as for any run.'
export const WITHOUT_BIDI_ANCHOR =
  'Without BiDi (Safari, Appium), a page the test leaves within tens of milliseconds is never captured.'
export const WITHOUT_BIDI_DRAIN =
  'Without BiDi, requests from a page the test leaves within tens of milliseconds are not listed.'
export const SELENIUM_JS_FILMSTRIP =
  'Chromium streams frames; other browsers poll.'
export const NETWORK_FLOOR =
  'Fetch and XHR calls carry headers and bodies; other loads carry timing and size, but no headers, body or, on Safari, status.'
export const NO_CUCUMBER_STEP_RERUN =
  'Under Cucumber a Gherkin step has no CLI filter of its own, so the dashboard reruns scenarios and features, not single steps.'
export const STARTUP_CAPS_ONLY =
  "Decides from the startup capabilities, so a hybrid app's webview half is captured as if it were still native."
export const TRACE_PATH_INFO_LOG =
  'Logs the path at info level, so a run that hides info messages does not show it.'
export const PYTHON_TRACE_PATH_LOG =
  'Logs the path (the folder, for per-test traces) at info level, which hides it unless the run enables info (`--log-cli-level=INFO` under pytest).'
export const NIGHTWATCH_ONE_SLICE_PER_MODULE =
  'For describe/it and exports-object tests, Nightwatch records one trace slice per module, keyed to its first test. Cucumber scenarios get one per scenario.'
export const SELENIUM_ARTIFACTS_BY_HAND =
  'No test covers the adapter producing and attaching the per-test files; check by hand with `pnpm --filter @wdio/selenium-devtools example:mocha:allure`.'
export const PYTHON_NO_ARTIFACT_OPTIONS =
  'The Python adapter has no `screenshot` / `video` options and no Allure attachment yet.'
export const PYTHON_NO_GHERKIN_GROUPS =
  'The Python adapter stamps no Feature or Step groups, so a pytest-bdd scenario is one flat test group.'
export const NIGHTWATCH_ROW_SCREENSHOT_BY_HAND =
  'No unit test attaches the row screenshot; check the dashboard with `pnpm demo:nightwatch`.'
export const NIGHTWATCH_METADATA_BY_HAND =
  'No test asserts the capabilities in the metadata the adapter sends; check the Metadata tab with `pnpm demo:nightwatch`.'
export const SERVICE_MANIFEST_BY_HAND =
  'No test covers the service turning the manifest on when an Allure reporter is configured; check by hand with one configured.'
export const PYTHON_NO_MANIFEST =
  'The Python adapter writes no artifacts manifest.'
export const OTEL_PUSH_CLI_ONLY =
  'Not wired into this adapter; push with the wdio-otel CLI after the run.'
export const SERVICE_SCREENSHOT_ALWAYS =
  'No option: every command row takes a screenshot, except on Appium, where only native sessions in live mode do.'
export const SELENIUM_SCREENSHOT_SWITCH_BY_HAND =
  'No unit test asserts that `captureScreenshots: false` skips the row screenshot; check on the Selenium example.'

export const NIGHTWATCH_BIDI_OPT_IN =
  'Nightwatch turns it on with `bidi: true` plus `webSocketUrl: true` in the capabilities.'
export const RUNNING_WAITS_ONLY =
  'A wait shows as running from the moment it starts; a page load or click shows once it has finished.'
export const WARM_RERUNS_SCOPE =
  'Mocha and Jasmine reruns reuse a browser per spec file (live, one capability); Run all, Cucumber and multiremote start one. `warmReruns: false` turns it off.'
export const COLD_RERUNS =
  'Every rerun starts the test command, its driver and a new browser.'
export const PYTHON_REPLAY_REPORT_NO_PAGES =
  'Reports the recorded responses it served and the events and commands it followed; compares no pages with the recording.'
export const REPLAY_REPORT_SMOKE =
  'Checked in a real browser: `pnpm smoke:ordered-replay` fails unless every replay of the race example reports it followed the recording.'
