import type { BaseDevToolsOptions } from '@wdio/devtools-shared'
import type { ServiceOptions } from '@wdio/devtools-service'
import type { DevToolsOptions as SeleniumOptions } from '@wdio/selenium-devtools/types'
import type { DevToolsOptions as NightwatchOptions } from '@wdio/nightwatch-devtools/types'

import type { FeatureId } from './features.js'
import type {
  AdapterId,
  Feature,
  OptionTarget as AnyOptionTarget
} from './types.js'

// Typed on the feature ids, so an option naming a misspelt feature fails to compile.
type OptionTarget = AnyOptionTarget<FeatureId>

type OwnKeys<T> = Exclude<keyof T, keyof BaseDevToolsOptions>

const WHERE_THE_BACKEND_LISTENS = {
  notFeature: 'Where the dashboard backend listens.'
}

// Keyed on the option types themselves, so a new option fails to compile until it is placed.
export const SHARED_OPTIONS: Record<keyof BaseDevToolsOptions, OptionTarget> = {
  port: WHERE_THE_BACKEND_LISTENS,
  hostname: WHERE_THE_BACKEND_LISTENS,
  screencast: { feature: 'filmstrip' },
  captureAssertions: { feature: 'assertion-capture' },
  recordOrder: { feature: 'record-order' },
  mcp: { feature: 'agent-live-run' },
  parallel: { feature: 'parallel-reruns' },
  watch: { feature: 'watch' },
  mode: { feature: 'trace-mode' },
  traceFormat: { feature: 'trace-format' },
  traceGranularity: { feature: 'per-test-granularity' },
  tracePolicy: { feature: 'retry-retention' },
  filmstrip: { feature: 'filmstrip' },
  emitArtifactsManifest: { feature: 'artifacts-manifest' },
  maskInputs: { feature: 'input-masking' },
  maskSelectors: { feature: 'input-masking' },
  secrets: { feature: 'input-masking' },
  traceResources: { feature: 'page-resources' }
}

export const SERVICE_OPTIONS: Record<OwnKeys<ServiceOptions>, OptionTarget> = {
  screenshot: { feature: 'per-test-artifacts' },
  video: { feature: 'per-test-artifacts' },
  devtoolsCapabilities: { feature: 'dashboard-window' },
  otel: { feature: 'otel-push' },
  warmReruns: { feature: 'warm-reruns' }
}

export const SELENIUM_OPTIONS: Record<
  OwnKeys<SeleniumOptions>,
  OptionTarget
> = {
  openUi: { feature: 'dashboard-window' },
  captureScreenshots: { feature: 'screenshot-switch' },
  rerunCommand: { feature: 'run-controls' },
  headless: { feature: 'headless' },
  screenshot: { feature: 'per-test-artifacts' },
  video: { feature: 'per-test-artifacts' }
}

export const NIGHTWATCH_OPTIONS: Record<
  OwnKeys<NightwatchOptions>,
  OptionTarget
> = {
  bidi: { feature: 'auto-bidi' },
  screenshot: { feature: 'per-test-artifacts' },
  video: { feature: 'per-test-artifacts' }
}

const TURNS_THE_ADAPTER_ON = {
  notFeature: 'Turns the adapter on.'
}

// Internal handshake variables (rerun reuse, runner cwd) come from the shared contract and are set by the backend, not by users.
/** `enable()` keywords, pytest flags and ini keys, and `DEVTOOLS_*` variables; a test reads the real ones from the source. */
export const PYTHON_OPTIONS: Record<string, OptionTarget> = {
  host: WHERE_THE_BACKEND_LISTENS,
  port: WHERE_THE_BACKEND_LISTENS,
  webdriver_cls: {
    notFeature:
      'Which WebDriver class to instrument, for a project that subclasses it.'
  },
  trace: { feature: 'trace-mode' },
  filmstrip: { feature: 'filmstrip' },
  a11y: { feature: 'a11y-overlay' },
  trace_policy: { feature: 'retry-retention' },
  trace_granularity: { feature: 'per-test-granularity' },
  mask_inputs: { feature: 'input-masking' },
  mask_selectors: { feature: 'input-masking' },
  secrets: { feature: 'input-masking' },
  trace_resources: { feature: 'page-resources' },
  record_order: { feature: 'record-order' },
  mcp: { feature: 'agent-live-run' },
  parallel: { feature: 'parallel-reruns' },
  watch: { feature: 'watch' },
  '--devtools': TURNS_THE_ADAPTER_ON,
  '--devtools-trace': { feature: 'trace-mode' },
  '--devtools-trace-granularity': { feature: 'per-test-granularity' },
  '--devtools-trace-policy': { feature: 'retry-retention' },
  '--devtools-no-mask-inputs': { feature: 'input-masking' },
  '--devtools-mask-selector': { feature: 'input-masking' },
  '--devtools-secret': { feature: 'input-masking' },
  '--devtools-secret-env': { feature: 'input-masking' },
  '--devtools-trace-resources': { feature: 'page-resources' },
  '--devtools-record-order': { feature: 'record-order' },
  '--devtools-mcp': { feature: 'agent-live-run' },
  '--devtools-parallel': { feature: 'parallel-reruns' },
  '--devtools-no-watch': { feature: 'watch' },
  devtools: TURNS_THE_ADAPTER_ON,
  devtools_trace: { feature: 'trace-mode' },
  devtools_trace_granularity: { feature: 'per-test-granularity' },
  devtools_trace_policy: { feature: 'retry-retention' },
  devtools_mask_inputs: { feature: 'input-masking' },
  devtools_mask_selectors: { feature: 'input-masking' },
  devtools_secret_envs: { feature: 'input-masking' },
  devtools_trace_resources: { feature: 'page-resources' },
  devtools_record_order: { feature: 'record-order' },
  devtools_mcp: { feature: 'agent-live-run' },
  devtools_parallel: { feature: 'parallel-reruns' },
  devtools_watch: { feature: 'watch' },
  DEVTOOLS_HOST: WHERE_THE_BACKEND_LISTENS,
  DEVTOOLS_PORT: WHERE_THE_BACKEND_LISTENS,
  DEVTOOLS_BACKEND_CMD: {
    notFeature: 'Which command launches the dashboard backend.'
  },
  DEVTOOLS_ENABLE: TURNS_THE_ADAPTER_ON,
  DEVTOOLS_BIDI: { feature: 'auto-bidi' },
  DEVTOOLS_OPEN: { feature: 'dashboard-window' },
  DEVTOOLS_TRACE: { feature: 'trace-mode' },
  DEVTOOLS_FILMSTRIP: { feature: 'filmstrip' },
  DEVTOOLS_A11Y: { feature: 'a11y-overlay' },
  DEVTOOLS_TRACE_POLICY: { feature: 'retry-retention' },
  DEVTOOLS_TRACE_GRANULARITY: { feature: 'per-test-granularity' },
  DEVTOOLS_MASK_INPUTS: { feature: 'input-masking' },
  DEVTOOLS_RECORD_ORDER: { feature: 'record-order' },
  DEVTOOLS_MCP: { feature: 'agent-live-run' },
  DEVTOOLS_PARALLEL: { feature: 'parallel-reruns' },
  DEVTOOLS_WATCH: { feature: 'watch' },
  DEVTOOLS_MASK_SELECTORS: { feature: 'input-masking' },
  DEVTOOLS_SECRET_ENVS: { feature: 'input-masking' },
  DEVTOOLS_TRACE_RESOURCES: { feature: 'page-resources' },
  DEVTOOLS_CAPTURE_TIMING: {
    notFeature:
      'A diagnostic that times trace capture; it changes nothing the run captures.'
  }
}

export const OPTION_MAPS: Record<
  AdapterId | 'shared',
  Record<string, OptionTarget>
> = {
  shared: SHARED_OPTIONS,
  'devtools-service': SERVICE_OPTIONS,
  'selenium-devtools': SELENIUM_OPTIONS,
  'nightwatch-devtools': NIGHTWATCH_OPTIONS,
  'selenium-devtools-py': PYTHON_OPTIONS
}

/** Every option names a declared feature, or says why it is not one. */
export function optionProblems(features: readonly Feature[]): string[] {
  const ids = new Set(features.map((f) => f.id))
  return Object.entries(OPTION_MAPS).flatMap(([owner, options]) =>
    Object.entries(options).flatMap(([option, target]) => {
      if ('feature' in target) {
        return ids.has(target.feature)
          ? []
          : [
              `option ${owner}.${option}: names unknown feature ${target.feature}`
            ]
      }
      return target.notFeature.trim()
        ? []
        : [`option ${owner}.${option}: not a feature, but no reason`]
    })
  )
}
