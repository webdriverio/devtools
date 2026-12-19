// WDIO-specific types live here. Cross-package types come from @wdio/devtools-shared.
//
// Re-exports below maintain backwards compatibility for external consumers of
// @wdio/devtools-service/types. New code should import directly from
// @wdio/devtools-shared.

import type { GetSnapshotOptions, GetSnapshotResult } from '@wdio/elements'

export {
  TraceType,
  type CommandLog,
  type ConsoleLog,
  type DocumentInfo,
  type LogLevel,
  type Metadata,
  type NetworkRequest,
  type PerformanceData,
  type PreservedAttempt,
  type PreservedStep,
  type ScreencastInfo,
  type TestStatus,
  type TraceLog,
  type Viewport
} from '@wdio/devtools-shared'

import type {
  BaseDevToolsOptions,
  TraceScreenshotPolicy,
  TraceVideoPolicy
} from '@wdio/devtools-shared'

// ScreencastFrame, ScreencastOptions hoisted to @wdio/devtools-shared; re-exported
// here for backwards compatibility with existing service-internal imports.
export type {
  DevToolsMode,
  ScreencastFrame,
  ScreencastOptions,
  TraceFormat,
  TraceGranularity,
  TraceRetentionPolicy
} from '@wdio/devtools-shared'

export interface ExtendedCapabilities extends WebdriverIO.Capabilities {
  'wdio:devtoolsOptions'?: ServiceOptions
}

export interface ServiceOptions extends BaseDevToolsOptions {
  /** Run the dashboard's reruns in a browser session kept open for each spec file, so a rerun starts no launcher,
   *  driver or browser. Live mode, one capability, Mocha or Jasmine; any other rerun starts as before.
   *  @default true */
  warmReruns?: boolean
  /** Per-test screenshot capture, attached to the trace artifacts and inline to
   *  Allure. `off` (default) | `on` | `only-on-failure`. Trace mode +
   *  `traceGranularity: 'test'` only. WDIO-service-specific for now. */
  screenshot?: TraceScreenshotPolicy
  /** Per-test video (screencast) capture, retained per the given policy and
   *  attached inline to Allure. `off` (default) or a retention policy. Trace
   *  mode + `traceGranularity: 'test'` only. WDIO-service-specific for now. */
  video?: TraceVideoPolicy
  /** Pushes this run's artifacts manifests to the OTLP endpoint named by `OTEL_EXPORTER_OTLP_*` env at the end of the run (trace and telemetry modes; requires `@wdio/opentelemetry`). `pushTimeoutMs` (default 30000) is how long the run waits for the push. */
  otel?: {
    artifactBaseUrl?: string
    traceZips?: boolean
    pushTimeoutMs?: number
    /**
     * Origins (`https://api.example.com`, `http://127.0.0.1:5000`) whose requests carry the running test attempt's `traceparent`, so the app's backend spans parent to the attempt span. Each is a scheme, host and optional port, with no path, query or hash. Absent means off: a matching request is held until it is continued, which adds latency, and a header to a third party would leak the trace ids, so the list names only the app's own origins. Which requests carry it depends on the browser: on Firefox with WebDriver BiDi every request to the origins is held, page loads included; Chrome and Edge hold fetch and XHR over CDP instead, which needs the optional peer `puppeteer-core`. Other browsers without BiDi cannot add the header, and the run warns.
     */
    propagateTo?: string[]
  }
  /**
   * capabilities used to launch the devtools application
   * @default
   * ```ts
   * {
   *   browserName: 'chrome',
   *   'goog:chromeOptions': {
   *     args: ['--window-size=1200,800']
   *   }
   * }
   */
  devtoolsCapabilities?: WebdriverIO.Capabilities
}

declare global {
  namespace WebdriverIO {
    interface ServiceOption extends ServiceOptions {}
    interface Browser {
      // Runtime DOM snapshot for agent auto-healing. Added by
      // @wdio/devtools-service in the before hook.
      getSnapshot(options?: GetSnapshotOptions): Promise<GetSnapshotResult>
      getTraceparent(): Promise<string | undefined>
    }
  }
}

declare module '@wdio/reporter' {
  interface TestStats {
    file?: string
    line?: number
    column?: number
    callSource?: string
    featureFile?: string
    featureLine?: number
    // Cucumber pickle augmentations (the WDIO Cucumber adapter attaches these
    // on scenarios; @wdio/reporter's base types don't include them). `argument`
    // already exists in the base with a different shape, so reads of its
    // Cucumber-specific fields stay locally cast in reporter.ts.
    pickle?: { uri?: string; location?: { line?: number } }
    uri?: string
    // Position among the suite's children, which the dashboard sorts by.
    order?: number
    // Set on a row that stands for a failed hook, which the dashboard drops when its suite runs again.
    hook?: boolean
  }

  interface SuiteStats {
    line?: string | number | null
    callSource?: string
    featureFile?: string
    featureLine?: number
    pickle?: { uri?: string; location?: { line?: number } }
    uri?: string
    order?: number
  }
}

/** Minimal contract `findStepDefinitionLocation` uses when matching against
 *  a Cucumber-expression step. The real instance comes from the optional
 *  `@cucumber/cucumber-expressions` peer — its types are loose across
 *  versions, so we pin only what's invoked. */
export interface CucumberExpressionLike {
  match(text: string): unknown
}

/** What the reporter knows of a retried test: its title, its suite's title and its file. */
export interface RetriedTest {
  title: string
  parent?: string
  file?: string
}

/** An outline example: its 1-based row line and the name Cucumber gives its scenario. */
export interface ExampleRow {
  line: number
  name: string
}

/** A scenario of a feature file: its 1-based line and, for an outline, its examples in order. */
export interface FeatureScenario {
  line: number
  examples: ExampleRow[]
}

export type StepDef = {
  kind: 'regex' | 'string' | 'expression'
  keyword?: string
  text?: string
  regex?: RegExp
  expr?: CucumberExpressionLike
  file: string
  line: number
  column: number
}
