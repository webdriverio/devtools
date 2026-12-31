import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import url from 'node:url'
import logger from '@wdio/logger'
import {
  DEFAULT_PARALLEL,
  NIGHTWATCH_CONFIG_FILENAMES,
  REUSE_ENV,
  RUNNER_ENV,
  WDIO_CONFIG_FILENAMES,
  parseInitialArgs,
  type RerunGroups,
  type RunnerRequestBody,
  type WarmRerunHandler
} from '@wdio/devtools-shared'
import {
  getFilterBuilder,
  groupFilterArgs,
  runAllFilters,
  warmFilterArgs,
  type RunAllSelection
} from './framework-filters.js'
import { genericCommand } from './generic-command.js'
import {
  RerunLanes,
  exitOf,
  killTree,
  type LaunchEntry
} from './rerun-lanes.js'
import { shareOut, splitFiles } from './run-all.js'
import { resolveNightwatchBin, resolveWdioBin } from './bin-resolver.js'

const log = logger('@wdio/devtools-runner')

/** How long a finished run's last frames may still be on their way over its socket. */
const LAST_FRAMES_MS = 500

/**
 * Has Nightwatch pick a free port for the driver it starts, as it does for its own parallel workers: the config's fixed
 * port serves one run at a time. One file, or a cucumber run, still takes a single process.
 */
const ownDriverPort = (framework = ''): string[] =>
  framework.toLowerCase() === 'nightwatch-cucumber'
    ? ['--workers=2']
    : ['--workers=2', '--test-worker']

/** The selection the run that started this backend was launched with; both are written in this process. */
function runAllSelection(): RunAllSelection {
  const wdioSpecs = (process.env[RUNNER_ENV.WDIO_INITIAL_SPECS] ?? '')
    .split(path.delimiter)
    .filter(Boolean)
  const raw = process.env[RUNNER_ENV.NIGHTWATCH_INITIAL_ARGS]
  const nightwatchArgs = parseInitialArgs(raw)
  if (raw && !nightwatchArgs) {
    log.warn(
      `Ignoring ${RUNNER_ENV.NIGHTWATCH_INITIAL_ARGS}: not a JSON array of strings`
    )
  }
  return { wdioSpecs, nightwatchArgs: nightwatchArgs ?? [] }
}

class TestRunner {
  /** The run on the dashboard: a rerun in several workers joins it, or each would read as a run of its own. */
  runId?: string
  /** The rerun being started, for its workers to say which one they are. */
  rerun = 0
  #child?: ChildProcess
  /** A rerun of several suites whose runner takes one filter a process. */
  #lanes?: RerunLanes
  #lastPayload?: RunnerRequestBody
  #registeredConfigFile?: string
  #baseDir = process.cwd()
  // Set on rerun spawn; consumed once by the next worker handshake so the
  // accumulated suite tree is preserved instead of wiped.
  #expectingRerunChild = false
  #onEarlyExit?: (reason: string) => void
  /** Whether the run in progress has reported a suite, and is of several; replaced by each run, so a late check reads its own. */
  #run = { reported: true, several: false }
  #warm?: WarmRerunHandler
  /** The rerun in progress, for one that waits for it. */
  #rerun?: { ended: Promise<void>; end: () => void; going: boolean }
  /** Fires when a run ends without reporting a test: no worker connected, or its spec did not load. */
  onEarlyExit(listener: (reason: string) => void) {
    this.#onEarlyExit = listener
  }
  /** The launcher's handler for reruns it can run in a browser session it keeps open; none spawns every rerun. */
  setWarmRerunHandler(handler: WarmRerunHandler | undefined) {
    this.#warm = handler
  }

  /** Whether a rerun is going on. */
  get rerunning(): boolean {
    return this.#rerun?.going === true
  }

  /** Settles once the rerun in progress is over, stopped or not. */
  get ended(): Promise<void> | undefined {
    return this.#rerun?.ended
  }

  #rerunStarts() {
    this.#rerun?.end()
    let end = () => {}
    const ended = new Promise<void>((resolve) => (end = resolve))
    const rerun = { ended, end: () => {}, going: true }
    rerun.end = () => {
      rerun.going = false
      end()
    }
    return (this.#rerun = rerun)
  }

  /** Waits for the rerun in progress to end by itself; false when a stop or another run came in between. */
  async rerunEnded(): Promise<boolean> {
    const run = this.#run
    await this.#rerun?.ended
    if (run === this.#run && (run.several || !run.reported)) {
      // The check that it ran its tests comes first, or this wait would hide a spec that did not load.
      await new Promise((resolve) => setTimeout(resolve, LAST_FRAMES_MS))
    }
    if (run !== this.#run) {
      return false
    }
    // Only one of those that wait goes next.
    this.#run = { reported: true, several: false }
    return true
  }

  dropWaiting(): void {
    this.#run = { reported: true, several: false }
    this.#rerun?.end()
  }

  noteReport(): void {
    this.#run.reported = true
  }

  // A worker that connected can still end with nothing run: a spec that does not compile, or a filter nothing matches.
  #checkReported(exit: string): void {
    const run = this.#run
    setTimeout(() => {
      // Of several suites one can fail to load while the others report, so the dashboard looks for what never ended.
      if (run === this.#run && (run.several || !run.reported)) {
        const reason = `Run ended without ${run.reported ? 'reporting this test' : 'running a test'} (${exit}). Its terminal output says why.`
        if (!run.reported) {
          log.warn(reason)
        }
        this.#onEarlyExit?.(reason)
      }
    }, LAST_FRAMES_MS).unref()
  }

  consumeRerunChildFlag(): boolean {
    const v = this.#expectingRerunChild
    this.#expectingRerunChild = false
    return v
  }

  registerConfigFile(configFile: string) {
    if (configFile && fs.existsSync(configFile)) {
      this.#registeredConfigFile = configFile
    }
  }

  #buildReuseEnv(payload: LaunchEntry): NodeJS.ProcessEnv {
    const childEnv: NodeJS.ProcessEnv = { ...process.env }
    if (payload.devtoolsHost && payload.devtoolsPort) {
      childEnv[REUSE_ENV.HOST] = payload.devtoolsHost
      childEnv[REUSE_ENV.PORT] = String(payload.devtoolsPort)
      childEnv[REUSE_ENV.REUSE] = '1'
    }
    if (this.runId) {
      childEnv[RUNNER_ENV.RUN_ID] = this.runId
    }
    childEnv[RUNNER_ENV.RERUN] = String(this.rerun)
    const own = {
      [REUSE_ENV.LAUNCH_COMMAND]: payload.launchCommand,
      [REUSE_ENV.PARALLEL_COMMAND]: payload.parallelCommand,
      [REUSE_ENV.REPLAY_FROM]: payload.replayFrom,
      [REUSE_ENV.SHARE]: payload.share
    }
    for (const [name, value] of Object.entries(own)) {
      // Deleted when this payload carries none: `childEnv` starts from our own
      // environment, so a backend that inherited the variable would otherwise
      // hand a stale command to every child it spawns.
      if (value) {
        childEnv[name] = value
      } else {
        delete childEnv[name]
      }
    }
    return childEnv
  }

  #spawnGeneric(
    payload: RunnerRequestBody,
    childEnv: NodeJS.ProcessEnv
  ): ChildProcess {
    this.#baseDir = process.env[RUNNER_ENV.RUNNER_CWD] || process.cwd()
    const [file, ...args] = genericCommand(payload)
    if (!file) {
      throw new Error('Invalid generic command: empty command')
    }
    log.info(`rerun: ${file} ${args.join(' ')}`)
    return spawn(file, args, {
      cwd: this.#baseDir,
      env: childEnv,
      stdio: 'inherit',
      detached: false
    })
  }

  #spawnFramework(
    payload: RunnerRequestBody,
    childEnv: NodeJS.ProcessEnv,
    isNightwatch: boolean,
    beside: boolean
  ): ChildProcess {
    const configPath = this.#resolveConfigPath(payload)
    this.#baseDir =
      process.env[RUNNER_ENV.RUNNER_CWD] || path.dirname(configPath)
    const args: string[] = isNightwatch
      ? [
          // Beside the config finds an install nested under it, the launch directory one under a shared config.
          resolveNightwatchBin(path.dirname(configPath), this.#baseDir),
          '--config',
          configPath,
          ...this.#buildFilters(payload),
          ...(beside ? ownDriverPort(payload.framework) : [])
        ].filter(Boolean)
      : [
          // Resolved here, not at module scope: it throws when @wdio/cli is
          // absent, which at import time killed the whole backend before it
          // served anything — for Nightwatch, Selenium and Python users who
          // never reach this branch, with an error naming a WDIO env var they
          // have never heard of. Mirrors resolveNightwatchBin above.
          resolveWdioBin(),
          'run',
          configPath,
          ...this.#buildFilters(payload)
        ].filter(Boolean)
    if (isNightwatch) {
      if (payload.entryType === 'test' && payload.label) {
        childEnv[REUSE_ENV.RERUN_ENTRY_TYPE] = 'test'
        childEnv[REUSE_ENV.RERUN_LABEL] = payload.label
      } else {
        delete childEnv[REUSE_ENV.RERUN_ENTRY_TYPE]
        delete childEnv[REUSE_ENV.RERUN_LABEL]
      }
    }
    const groups = isNightwatch ? undefined : this.#workerGroups(payload)
    if (groups) {
      childEnv[REUSE_ENV.GROUPS] = JSON.stringify(groups)
    }
    // A filter that matches nothing makes the runner report the spec as
    // skipped with no other output, so the resolved argv is the only way to
    // tell a bad spec path from a bad name filter.
    log.info(`rerun: ${process.execPath} ${args.join(' ')}`)
    return spawn(process.execPath, args, {
      cwd: this.#baseDir,
      env: childEnv,
      stdio: 'inherit',
      detached: false
    })
  }

  #waitForSpawn(child: ChildProcess): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', (error) => {
        this.#forgetRun()
        reject(error)
      })
    })
  }

  async run(payload: RunnerRequestBody) {
    // A warm rerun still running holds its spec's session; stopping it frees the slot for this one.
    this.#warm?.stop()
    if (this.#child || this.#lanes) {
      this.stop()
      await new Promise<void>((resolve) => setTimeout(resolve, 500))
    }
    this.#run = { reported: false, several: Boolean(payload.groups) }
    const { end } = this.#rerunStarts()
    try {
      await this.#launch(payload, end)
    } catch (error) {
      this.#run.reported = true
      end()
      throw error
    }
  }

  async #launch(payload: RunnerRequestBody, end: () => void): Promise<void> {
    // devtoolsHost/Port in the payload = REUSE handshake (rerun child).
    this.#expectingRerunChild = Boolean(
      payload.devtoolsHost && payload.devtoolsPort
    )
    const isNightwatch = (payload.framework || '')
      .toLowerCase()
      .startsWith('nightwatch')
    // Plugins that supply their own rerun template (e.g. selenium — runs
    // under mocha/jest/vitest/cucumber, none of which use wdioBin).
    const isGenericShell =
      !isNightwatch && Boolean(payload.rerunCommand || payload.launchCommand)

    const several = payload.runAll ? undefined : payload.groups
    const spawnOne = (entry: LaunchEntry) => {
      const childEnv = this.#buildReuseEnv(entry)
      return isGenericShell
        ? this.#spawnGeneric(entry, childEnv)
        : this.#spawnFramework(entry, childEnv, isNightwatch, Boolean(several))
    }
    const shares = isGenericShell ? shareOut(payload) : undefined
    if (shares) {
      this.#launchLanes(payload, shares, spawnOne, end)
      return
    }
    if (several && (isNightwatch || isGenericShell)) {
      // Nightwatch takes the name of one test; the others all of a suite's in one process.
      const lanes = isNightwatch
        ? several
        : several.map((group) => [{ ...group[0], groups: [group] }])
      this.#launchLanes(payload, lanes, spawnOne, end)
      return
    }
    if (
      !payload.groups &&
      !isNightwatch &&
      !isGenericShell &&
      (await this.#runWarm(payload, this.#buildReuseEnv(payload), end))
    ) {
      return
    }
    const child = spawnOne(payload)
    this.#child = child
    this.#lastPayload = payload
    child.once('close', (code, signal) => {
      end()
      // stop() detached this child already, and a later run() may own the slot.
      if (this.#child !== child) {
        return
      }
      this.#ended(exitOf(code, signal))
    })
    await this.#waitForSpawn(child)
  }

  #launchLanes(
    payload: RunnerRequestBody,
    groups: LaunchEntry[][],
    spawnOne: (entry: LaunchEntry) => ChildProcess,
    end: () => void
  ): void {
    const { devtoolsHost, devtoolsPort } = payload
    const lanes = new RerunLanes(groups, (entry) =>
      spawnOne({ ...entry, devtoolsHost, devtoolsPort })
    )
    this.#lanes = lanes
    void lanes.run(payload.parallel).then((exit) => {
      end()
      if (this.#lanes === lanes) {
        this.#ended(exit)
      }
    })
  }

  #ended(exit: string): void {
    const neverConnected = this.#expectingRerunChild
    this.#forgetRun()
    if (neverConnected) {
      const reason = `Run exited before reporting (${exit})`
      log.warn(reason)
      this.#onEarlyExit?.(reason)
    } else {
      this.#checkReported(exit)
    }
  }

  #forgetRun(): void {
    this.#child = undefined
    this.#lanes = undefined
    this.#lastPayload = undefined
    this.#expectingRerunChild = false
    this.#baseDir = process.cwd()
  }

  #workerGroups(payload: RunnerRequestBody): RerunGroups | undefined {
    if (payload.runAll) {
      // With a `--spec`, WebdriverIO ignores the spec files the launcher gives each capability.
      return runAllSelection().wdioSpecs.length
        ? undefined
        : splitFiles(payload, (entry) => this.#normaliseSpecFile(entry))
    }
    return payload.groups && { groups: this.#rerunGroups(payload.groups) }
  }

  #rerunGroups(groups: readonly RunnerRequestBody[][]): RerunGroups['groups'] {
    // In another worker's hands, so no filter may take them too.
    const suites = groups
      .flat()
      .flatMap(({ entryType, fullTitle }) =>
        entryType === 'suite' && fullTitle ? [fullTitle] : []
      )
    return groups.map((entries) => {
      const specFile = this.#normaliseSpecFile(entries[0])
      if (!specFile) {
        throw new Error(`No spec file is known for ${entries[0].uid}`)
      }
      return {
        specFile,
        options: groupFilterArgs(entries[0].framework, entries, suites)
      }
    })
  }

  /** Hands the rerun to the warm handler; false when there is none or it declines, and the rerun spawns cold. */
  async #runWarm(
    payload: RunnerRequestBody,
    childEnv: NodeJS.ProcessEnv,
    end: () => void
  ): Promise<boolean> {
    const specFile = payload.runAll
      ? undefined
      : this.#normaliseSpecFile(payload)
    const args = warmFilterArgs(
      (payload.framework || '').toLowerCase(),
      payload
    )
    if (!this.#warm || !specFile || !args) {
      return false
    }
    // Only what this rerun sets: the worker inherits the rest from the launcher.
    const env = Object.fromEntries(
      Object.entries(childEnv).filter(
        (entry): entry is [string, string] =>
          entry[0].startsWith('DEVTOOLS_') &&
          entry[1] !== undefined &&
          entry[1] !== process.env[entry[0]]
      )
    )
    try {
      const started = await this.#warm.run(
        { specFile, args, env },
        (reason) => {
          end()
          this.#expectingRerunChild = false
          log.warn(reason)
          this.#onEarlyExit?.(reason)
        },
        (exit) => {
          end()
          this.#checkReported(exit)
        }
      )
      if (started) {
        log.info(`rerun warm: ${specFile} ${JSON.stringify(args)}`)
      }
      return started
    } catch (error) {
      log.warn(
        `warm rerun failed to start, spawning it: ${(error as Error).message}`
      )
      return false
    }
  }

  stop() {
    this.#warm?.stop()
    // The dashboard is told of a stop by its route.
    this.dropWaiting()
    if (this.#child) {
      killTree(this.#child)
    }
    this.#lanes?.stop()
    // At once, so a follow-up /api/tests/run isn't blocked by a child that SIGKILL has yet to reach.
    this.#forgetRun()
  }

  #buildFilters(payload: RunnerRequestBody) {
    const framework = (payload.framework || '').toLowerCase()
    if (
      payload.groups &&
      !payload.runAll &&
      !framework.startsWith('nightwatch')
    ) {
      // No `--spec`: with one, WebdriverIO ignores the spec files the launcher gives each capability.
      return ['--maxInstances', String(payload.parallel ?? DEFAULT_PARALLEL)]
    }
    const specFile = payload.runAll
      ? undefined
      : this.#normaliseSpecFile(payload)
    const line = specFile ? this.#resolveLineNumber(payload) : undefined
    const specArg = specFile
      ? line
        ? `${specFile}:${line}`
        : specFile
      : undefined

    // framework is `string` from the HTTP payload; getFilterBuilder
    // validates it against its known-runner Map and falls back to the
    // default spec-only builder for anything unrecognised.
    const builder = getFilterBuilder(framework)
    const baseFilters = builder({ specArg, payload })

    if (payload.runAll) {
      baseFilters.push(
        ...runAllFilters(framework, runAllSelection(), payload.parallel)
      )
    }

    return baseFilters
  }

  #resolveLineNumber(payload: RunnerRequestBody) {
    if (payload.lineNumber && payload.lineNumber > 0) {
      return payload.lineNumber
    }
    const source = payload.callSource?.trim() || this.#lastPayload?.callSource
    if (!source) {
      return this.#lastPayload?.lineNumber
    }
    const match = /:(\d+)(?::\d+)?$/.exec(source)
    return match ? Number(match[1]) : this.#lastPayload?.lineNumber
  }

  #normaliseSpecFile(payload: RunnerRequestBody) {
    const candidate = this.#getSpecCandidate(payload)
    return candidate ? this.#toFsPath(candidate) : undefined
  }

  #getSpecCandidate(payload?: RunnerRequestBody) {
    return (
      payload?.specFile ||
      this.#extractSpecFromCallSource(payload?.callSource) ||
      this.#lastPayload?.specFile
    )
  }

  #extractSpecFromCallSource(source?: string) {
    if (!source) {
      return undefined
    }
    const match = /^(.*?):\d+:\d+$/.exec(source.trim())
    return match?.[1] ?? source
  }

  #toFsPath(candidate: string) {
    const filePath = candidate.startsWith('file://')
      ? url.fileURLToPath(candidate)
      : candidate
    return path.isAbsolute(filePath)
      ? filePath
      : path.resolve(this.#baseDir, filePath)
  }

  #resolveConfigPath(payload?: RunnerRequestBody) {
    const specCandidate = this.#getSpecCandidate(payload)
    const specDir = specCandidate
      ? path.dirname(this.#toFsPath(specCandidate))
      : undefined

    const isNightwatch = (payload?.framework || '')
      .toLowerCase()
      .startsWith('nightwatch')
    const candidates = this.#dedupeCandidates([
      payload?.configFile,
      this.#lastPayload?.configFile,
      this.#registeredConfigFile,
      process.env[RUNNER_ENV.WDIO_CONFIG],
      process.env[RUNNER_ENV.NIGHTWATCH_CONFIG],
      this.#findConfigFromSpec(specCandidate, isNightwatch),
      ...this.#expandDefaultConfigsFor(this.#baseDir, isNightwatch),
      ...this.#expandDefaultConfigsFor(
        path.resolve(this.#baseDir, 'example'),
        isNightwatch
      ),
      ...this.#expandDefaultConfigsFor(specDir, isNightwatch)
    ])

    for (const candidate of candidates) {
      const resolved = this.#toFsPath(candidate)
      if (fs.existsSync(resolved)) {
        return resolved
      }
    }

    const runner = isNightwatch ? 'Nightwatch' : 'WDIO'
    throw new Error(
      `Cannot locate ${runner} config. Tried:\n${candidates
        .map((c) => ` • ${this.#toFsPath(c)}`)
        .join('\n')}`
    )
  }

  #findConfigFromSpec(specFile?: string, nightwatch = false) {
    if (!specFile) {
      return undefined
    }

    const filenames = nightwatch
      ? [...NIGHTWATCH_CONFIG_FILENAMES, ...WDIO_CONFIG_FILENAMES]
      : WDIO_CONFIG_FILENAMES
    const fsSpec = this.#toFsPath(specFile)
    let dir = path.dirname(fsSpec)
    const root = path.parse(dir).root

    while (dir && dir !== root) {
      for (const file of filenames) {
        const candidate = path.join(dir, file)
        if (fs.existsSync(candidate)) {
          return candidate
        }
      }
      const parent = path.dirname(dir)
      if (parent === dir) {
        break
      }
      dir = parent
    }

    return undefined
  }

  #expandDefaultConfigsFor(baseDir?: string, nightwatch = false) {
    if (!baseDir) {
      return []
    }
    const filenames = nightwatch
      ? [...NIGHTWATCH_CONFIG_FILENAMES, ...WDIO_CONFIG_FILENAMES]
      : WDIO_CONFIG_FILENAMES
    return filenames.map((file) => path.resolve(baseDir, file))
  }

  #dedupeCandidates(values: Array<string | undefined>) {
    return Array.from(
      new Set(
        values.filter(
          (value): value is string =>
            typeof value === 'string' && value.length > 0
        )
      )
    )
  }
}

export const testRunner = new TestRunner()
