import type { RunnerRequestBody } from './runner.js'
import type { Metadata, RunCapabilities, RunnerOptions } from './types.js'

/** What the dashboard offers when an adapter declares nothing. */
export const DEFAULT_CAPABILITIES: RunCapabilities = {
  canRunSuites: true,
  canRunTests: true,
  canRunAll: true
}

// A Gherkin step has no CLI filter of its own, so a Cucumber runner reruns scenarios and features only.
const CUCUMBER_CAPABILITIES: RunCapabilities = {
  canRunSuites: true,
  canRunTests: false,
  canRunAll: true
}

/** Per-runner defaults where they differ from DEFAULT_CAPABILITIES, keyed by the lower-cased runner id. */
export const FRAMEWORK_CAPABILITIES: Record<string, RunCapabilities> = {
  cucumber: CUCUMBER_CAPABILITIES,
  'nightwatch-cucumber': CUCUMBER_CAPABILITIES
}

const runnerOptionsOf = (metadata: Metadata | undefined) =>
  metadata?.options as RunnerOptions | undefined

/** Whether a save reruns what the dashboard reran last: it does unless the config says `watch: false`. */
export const isWatchOn = (metadata: Metadata | undefined): boolean =>
  runnerOptionsOf(metadata)?.watch !== false

/** The runner that recorded a stream: `Metadata.runner`, else the same fact under its older name, `options.framework`. */
export function runnerOf(metadata: Metadata | undefined): string | undefined {
  return metadata?.runner ?? runnerOptionsOf(metadata)?.framework
}

/** The run controls a session gets: what it declared over the defaults, else its runner's defaults. */
export function resolveRunCapabilities(
  metadata: Metadata | undefined
): RunCapabilities {
  const declared = runnerOptionsOf(metadata)?.runCapabilities
  if (declared) {
    return { ...DEFAULT_CAPABILITIES, ...declared }
  }
  return (
    FRAMEWORK_CAPABILITIES[runnerOf(metadata)?.toLowerCase() ?? ''] ||
    DEFAULT_CAPABILITIES
  )
}

/** The config file the run was launched with: `configFilePath`, else `configFile`. */
export function configPathOf(
  metadata: Metadata | undefined
): string | undefined {
  const options = runnerOptionsOf(metadata)
  return options?.configFilePath || options?.configFile
}

/** The run request that reruns an entry, with the launch settings the run's metadata carries: what the dashboard's
 *  run buttons send to `TESTS_API.run`. */
export function runPayload(
  metadata: Metadata | undefined,
  detail: Omit<
    RunnerRequestBody,
    | 'runAll'
    | 'framework'
    | 'rerunCommand'
    | 'launchCommand'
    | 'parallelCommand'
  >,
  runAll: boolean
): RunnerRequestBody {
  const options = runnerOptionsOf(metadata)
  return {
    ...detail,
    runAll,
    framework: runnerOf(metadata),
    configFile: configPathOf(metadata),
    rerunCommand: options?.rerunCommand,
    launchCommand: options?.launchCommand,
    parallelCommand: options?.parallelCommand
  }
}

/** The spec file an entry runs: its own, or the file its call site names. */
export function specFileOf(
  detail: Pick<RunnerRequestBody, 'specFile' | 'callSource'>
): string | undefined {
  if (detail.specFile) {
    return detail.specFile
  }
  const source = detail.callSource
  if (source?.startsWith('file://')) {
    try {
      return new URL(source).pathname
    } catch {
      return source
    }
  }
  return source?.match(/^(.*?):\d+:\d+$/)?.[1] || source
}

/** Why a run of one test, or of one suite, is refused for a runner that cannot filter to it. */
export const SINGLE_TEST_REFUSAL =
  'Single-test execution is not supported by this framework.'
export const SUITE_REFUSAL =
  'Suite execution is not supported by this framework.'
export const RUN_ALL_REFUSAL =
  'Running every test at once is not supported by this framework.'

/** The uid that names the whole tree: the dashboard's Run All control, and `LiveRerunRequest.testUid` to run every test.
 *  `RunnerRequestBody`'s `runAll` flag is derived from it, so a refusal is judged against `canRunAll`. */
export const RUN_ALL_UID = '*'
