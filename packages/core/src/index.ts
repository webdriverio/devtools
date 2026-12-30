// Framework-agnostic capture/reporter logic shared by @wdio/devtools-*
// adapters. See ARCHITECTURE.md § Packages and CLAUDE.md § Layering.

// `action-mapping` and `console` moved to `shared` — the trace transforms need
// them and must not depend on adapter logic. Re-exported here, and only these
// names, so adapters keep importing them from `core` unchanged.
export {
  ASSERT_ACTION_CLASS,
  FILL_METHODS,
  formatActionTitle,
  mapAssertCommand,
  mapCommandToAction,
  type TraceAction
} from '@wdio/devtools-shared'
export * from './action-snapshot.js'
export * from './artifact-naming.js'
export * from './capture-timing.js'
export * from './artifacts-manifest.js'
export type {
  ArtifactManifestTest,
  ArtifactsManifest,
  TraceArtifact
} from '@wdio/devtools-shared'
export * from './allure-artifacts.js'
export * from './attempt-tracker.js'
export * from './screenshot-artifact.js'
export * from './video-slice.js'
export * from './with-timeout.js'
export * from './capture-call-guard.js'
export * from './webdriver-http.js'
export * from './appium-interceptor.js'
export * from './network-replay.js'
export * from './network-replay-selenium.js'
export * from './ordered-replay.js'
export * from './ordered-replay-commands.js'
export * from './replay-recording.js'
export * from './replay-request-key.js'
export * from './network-twins.js'
export * from './page-bodies.js'
export * from './selenium-bidi.js'
export * from './viewport.js'
export * from './assert-patcher.js'
export * from './assertion-scope.js'
export * from './expect-capture.js'
export * from './element-snapshot.js'
export * from './element-scripts.js'
export * from './element-types.js'
// The trace transforms moved to `@wdio/devtools-trace` so the backend can
// reach them without importing core. Re-exported per module rather than as one
// `export *` so core's surface stays exactly what it was — `trace-transcript`
// is deliberately absent here, as it was before the move.
export * from '@wdio/devtools-trace/sha1'
export * from '@wdio/devtools-trace/trace-action-events'
export * from '@wdio/devtools-trace/trace-console'
export * from '@wdio/devtools-trace/trace-hierarchy'
export * from '@wdio/devtools-trace/trace-exporter'
export * from './trace-finalizer.js'
export * from '@wdio/devtools-trace/trace-frame-snapshots'
export * from '@wdio/devtools-trace/trace-retention'
export * from '@wdio/devtools-trace/trace-sources'
export * from '@wdio/devtools-trace/trace-har'
export * from '@wdio/devtools-trace/trace-mutations'
export * from '@wdio/devtools-trace/trace-snapshots'
export * from '@wdio/devtools-trace/trace-zip-writer'
export * from './bidi.js'
export * from './bidi-network-events.js'
export * from './bidi-started-response.js'
export * from './bidi-attach.js'
export * from './bidi-preload.js'
export * from './network-row-id.js'
export * from './replayed-requests.js'
export {
  ANSI_REGEX,
  CONSOLE_METHODS,
  ERROR_INDICATORS,
  LOG_LEVEL_PATTERNS,
  LOG_SOURCES,
  SPINNER_RE,
  chromeLogLevelToLogLevel,
  createConsoleLogEntry,
  detectLogLevel,
  isInternalStreamLine,
  mapChromeBrowserLogs,
  stripAnsi,
  type LogSource
} from '@wdio/devtools-shared'
export * from './uid.js'
export * from './net.js'
export * from './request-type.js'
export * from './stack.js'
export * from './terminal-lines.js'
export * from './terminal-throttle.js'
export * from './error.js'
export * from './final-frame.js'
export * from './folded-start.js'
export * from './finalize-screencast.js'
export * from './driver-activity.js'
export * from './capture-mask.js'
export * from './order-recording.js'
export * from './secret-redaction.js'
export * from './output-dir.js'
export * from './page-shots.js'
export * from './bidi-shots.js'
export * from './performance-capture.js'
export * from './read-value-locators.js'
export * from './retry-tracker.js'
export * from './run-id.js'
export * from './screencast.js'
export * from '@wdio/devtools-trace/screencast-trace'
export * from './browser-focus.js'
export * from './dashboard-window.js'
export * from './script-loader.js'
export * from './session-capturer.js'
export * from './spec-trace-helpers.js'
export * from './slice-release.js'
export * from './payload-spill.js'
export * from './suite-helpers.js'
export * from './test-discovery.js'
export * from './test-reporter.js'
export * from './video-encoder.js'
