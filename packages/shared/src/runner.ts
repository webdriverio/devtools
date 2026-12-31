/**
 * HTTP contracts for the runner endpoints. Imported by the backend route
 * handlers and the app's fetch callers — keeps the body shape in lockstep
 * across the wire instead of relying on `Record<string, unknown>`.
 */

export const TESTS_API = {
  run: '/api/tests/run',
  stop: '/api/tests/stop'
} as const

/** WebdriverIO config file names, in the order a search prefers them. */
export const WDIO_CONFIG_FILENAMES = [
  'wdio.conf.ts',
  'wdio.conf.js',
  'wdio.conf.cjs',
  'wdio.conf.mjs'
] as const

/** Nightwatch config file names, in the order a search prefers them. */
export const NIGHTWATCH_CONFIG_FILENAMES = [
  'nightwatch.conf.cjs',
  'nightwatch.conf.js',
  'nightwatch.conf.ts',
  'nightwatch.conf.mjs',
  'nightwatch.json'
] as const

/**
 * Environment variables the backend's rerun spawner sets on the child
 * process: how the adapter (service/nightwatch/selenium/python) detects the
 * reuse-mode handshake and connects to the existing dashboard backend instead
 * of starting a new one, plus what the child cannot work out for itself.
 * `LAUNCH_COMMAND` is that second kind — a child is spawned with one test
 * named on its command line, so an adapter deriving its Run-all command from
 * its own invocation would republish "run that one test" as the command for
 * running everything, and its arguments no longer say what it was narrowed
 * from. Single source of truth — typos in any leg of the handshake silently
 * break reruns, so every package on both sides references this object.
 */
export const REUSE_ENV = {
  REUSE: 'DEVTOOLS_APP_REUSE',
  HOST: 'DEVTOOLS_APP_HOST',
  PORT: 'DEVTOOLS_APP_PORT',
  RERUN_LABEL: 'DEVTOOLS_RERUN_LABEL',
  RERUN_ENTRY_TYPE: 'DEVTOOLS_RERUN_ENTRY_TYPE',
  LAUNCH_COMMAND: 'DEVTOOLS_RERUN_LAUNCH_COMMAND',
  /** The preserved test whose recorded responses the rerun serves (`BASELINE_API.responses`). */
  REPLAY_FROM: 'DEVTOOLS_REPLAY_FROM',
  /** The suites a WebdriverIO run shares out between its workers (`RerunGroups`, JSON). */
  GROUPS: 'DEVTOOLS_RERUN_GROUPS',
  /** `RunnerOptions.parallelCommand`, which a rerun's own command line no longer says either. */
  PARALLEL_COMMAND: 'DEVTOOLS_RERUN_PARALLEL_COMMAND',
  /** `2/3`: Run all started three processes, and this one takes every third suite from the second on. */
  SHARE: 'DEVTOOLS_RUN_SHARE'
} as const

/**
 * Environment variables the WDIO service writes during `onPrepare` (config
 * path it detected, initial --spec args) so the backend's rerun spawner can
 * relaunch with the same config. Also covers DEVTOOLS_RUNNER_CWD which the
 * backend reads to know which directory to spawn the child in. Bin-override
 * vars (DEVTOOLS_WDIO_BIN, DEVTOOLS_NIGHTWATCH_BIN) live here too — they're
 * test-rig overrides that backend's bin-resolver respects. RUN_ID is stamped
 * before any worker forks so every worker of one run inherits it and reports
 * the same run identity (see `WORKER_WS_QUERY.runId`). RERUN numbers a rerun
 * the backend spawns (see `WORKER_WS_QUERY.rerun`). DASHBOARD_HOST/PORT
 * name the dashboard the launcher started or reused, for a worker whose
 * capabilities lack it: in watch mode every run forks a new worker that
 * attaches to the last run's session, and its capabilities carry no
 * `wdio:devtoolsOptions`. WARM_RERUN marks a dashboard rerun the launcher
 * runs in the session an earlier rerun of its spec left open, which the
 * service resets first; a plain watch-mode run is left as it is. KEPT_SESSION
 * marks every worker whose session the launcher keeps for later reruns: it
 * reports `KEPT_SESSION_CLEAN` once its run has cleaned up after itself.
 */
export const RUNNER_ENV = {
  RUN_ID: 'DEVTOOLS_RUN_ID',
  RERUN: 'DEVTOOLS_RERUN',
  WARM_RERUN: 'DEVTOOLS_WARM_RERUN',
  KEPT_SESSION: 'DEVTOOLS_KEPT_SESSION',
  DASHBOARD_HOST: 'DEVTOOLS_DASHBOARD_HOST',
  DASHBOARD_PORT: 'DEVTOOLS_DASHBOARD_PORT',
  /** How many suites the dashboard may run at once (`BaseDevToolsOptions.parallel`). */
  PARALLEL: 'DEVTOOLS_PARALLEL',
  WDIO_CONFIG: 'DEVTOOLS_WDIO_CONFIG',
  NIGHTWATCH_CONFIG: 'DEVTOOLS_NIGHTWATCH_CONFIG',
  WDIO_INITIAL_SPECS: 'DEVTOOLS_WDIO_INITIAL_SPECS',
  // The selection the Nightwatch run was launched with (specs, --tag, --env, ...), without --config; see encodeInitialArgs.
  NIGHTWATCH_INITIAL_ARGS: 'DEVTOOLS_NIGHTWATCH_INITIAL_ARGS',
  RUNNER_CWD: 'DEVTOOLS_RUNNER_CWD',
  WDIO_BIN: 'DEVTOOLS_WDIO_BIN',
  NIGHTWATCH_BIN: 'DEVTOOLS_NIGHTWATCH_BIN'
} as const

/** The value of `RUNNER_ENV.NIGHTWATCH_INITIAL_ARGS`: a JSON array of strings. */
export function encodeInitialArgs(args: readonly string[]): string {
  return JSON.stringify(args)
}

/** The arguments `encodeInitialArgs` wrote, or undefined for an absent or malformed value. */
export function parseInitialArgs(
  raw: string | undefined
): string[] | undefined {
  if (!raw) {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  return Array.isArray(parsed) && parsed.every((a) => typeof a === 'string')
    ? parsed
    : undefined
}

/**
 * Slots an adapter leaves in its `rerunCommand`, which the backend fills in
 * when the dashboard reruns one entry. The two differ in what they select by,
 * and the difference is not cosmetic:
 *
 * - `testName` is a NAME PATTERN. It is regex-escaped on substitution because
 *   every runner that consumes it filters by regex (mocha `--grep`, jest
 *   `--testNamePattern`, cucumber `--name`).
 * - `testId` is an EXACT id, substituted verbatim and shell-quoted. pytest
 *   selects by nodeid (`file.py::Class::test`), matched literally, so the
 *   escaping `testName` needs would corrupt it — measured, `pytest
 *   'test_thing\.py::test_a'` collects nothing.
 *
 * A template carries one or the other; `testId` is filled from the entry's
 * `uid`, `testName` from its label.
 */
export const RERUN_SLOT = {
  testName: '{{testName}}',
  testId: '{{testId}}',
  /** In a `parallelCommand`: how many suites run at once. */
  parallel: '{{parallel}}'
} as const

/** The status of a run that waited for its turn (`afterRun`) and lost it. */
export const RUN_OVERTAKEN_STATUS = 410

export const isParallelCount = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) > 0

/** Adapters call this where options arrive, as `assertDevToolsMode`: a WebdriverIO run of 0 at once never ends. */
export function assertParallel(parallel: unknown): void {
  if (parallel !== undefined && !isParallelCount(parallel)) {
    throw new Error(
      `DevTools option "parallel" is ${String(parallel)}; expected an integer from 1`
    )
  }
}

/** What `RUNNER_ENV.PARALLEL` says; undefined when it says nothing usable. */
export const parallelFromEnv = (
  env: Record<string, string | undefined>
): number | undefined => {
  const said = Number(env[RUNNER_ENV.PARALLEL])
  return isParallelCount(said) ? said : undefined
}

/** How many suites a run started from the dashboard runs at once, unless `parallel` says otherwise. */
export const DEFAULT_PARALLEL = 3

/** `RerunGroup`s, and whether the spec files none of them names run too. */
export interface RerunGroups {
  groups: RerunGroup[]
  others?: boolean
}

/** Which of how many a process of Run all is, from `REUSE_ENV.SHARE`; undefined when it runs everything. */
export function shareFromEnv(
  env: Record<string, string | undefined>
): { index: number; of: number } | undefined {
  const [, index, of] = /^(\d+)\/(\d+)$/.exec(env[REUSE_ENV.SHARE] ?? '') ?? []
  return of ? { index: Number(index) - 1, of: Number(of) } : undefined
}

/** One suite of a run several browsers share: the spec file its worker runs, and the runner options that pick its tests. */
export interface RerunGroup {
  specFile: string
  /** Laid over the worker's own config, e.g. `{ mochaOpts: { grep } }`. */
  options: Record<string, unknown>
}

/** POST /api/tests/run body. */
export interface RunnerRequestBody {
  uid: string
  entryType: 'suite' | 'test'
  specFile?: string
  fullTitle?: string
  label?: string
  callSource?: string
  runAll?: boolean
  framework?: string
  configFile?: string
  lineNumber?: number
  devtoolsHost?: string
  devtoolsPort?: number
  featureFile?: string
  featureLine?: number
  suiteType?: string
  rerunCommand?: string
  launchCommand?: string
  parallelCommand?: string
  preserveBaseline?: boolean
  /** Start once the rerun in progress has ended, instead of stopping it; refused with `RUN_OVERTAKEN_STATUS` when a stop or another run came in between. */
  afterRun?: boolean
  /** Rerun serving this preserved test's recorded responses; implies `preserveBaseline`. */
  replayFrom?: string
  /** The save this rerun is for (`FileSavedWsPayload.save`); another dashboard's rerun for the same one is left out. */
  save?: number
  /** Several tests or suites to run, by the suite they are in, instead of this one alone, which is the first of them. A suite's own run in order. With `runAll`, every suite the dashboard knows. */
  groups?: RunnerRequestBody[][]
  /** How many suites run at once; without it Run all runs as the run was launched. */
  parallel?: number
}

/** 200 response from /api/tests/run and /api/tests/stop. */
export interface RunnerOkResponse {
  ok: true
}

/** 4xx response shape from runner endpoints. */
export interface RunnerErrorResponse {
  error: string
}

/**
 * The message a kept-session worker sends its launcher once its run has cleaned up the session (the adapter's
 * end-of-run hook finished). A session whose run ended without it may still hold that run's state, such as a
 * network intercept, so it is not reused.
 */
export const KEPT_SESSION_CLEAN = 'devtoolsKeptSessionClean'

/** A dashboard rerun handed to an adapter's launcher to run in a browser session it keeps open between reruns. */
export interface WarmRerunRequest {
  /** Absolute path of the spec file the rerun runs. */
  specFile: string
  /** The runner options that pick the rerun's tests, e.g. `{ mochaOpts: { grep } }`, as a cold rerun's flags set them. */
  args: Record<string, unknown>
  /** The devtools variables a cold rerun's process would be started with, for the rerun's worker. */
  env: Record<string, string>
}

/** Runs dashboard reruns warm in the launcher's process; the backend spawns a cold rerun for any it declines. */
export interface WarmRerunHandler {
  /** Starts the rerun; false when it cannot run warm. `onEarlyExit` is told when it ends before its session starts, `onEnd` when it ends after. */
  run(
    request: WarmRerunRequest,
    onEarlyExit: (reason: string) => void,
    onEnd?: (exit: string) => void
  ): Promise<boolean>
  /** Stops the warm rerun in progress, if any. */
  stop(): void
}
