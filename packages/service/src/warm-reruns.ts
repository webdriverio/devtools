// Dashboard reruns run in a browser session kept open for each spec file, as WebdriverIO's watch mode keeps it: every
// rerun forks a worker that attaches to that session, so the launcher, the driver and the browser start only once.

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import logger from '@wdio/logger'
import { errorMessage } from '@wdio/devtools-core'
import {
  KEPT_SESSION_CLEAN,
  RUNNER_ENV,
  type WarmRerunHandler,
  type WarmRerunRequest
} from '@wdio/devtools-shared'

const log = logger('@wdio/devtools-service:warm-reruns')

/** Reruns one session serves before it is ended and the next rerun starts a fresh browser. */
export const RERUNS_PER_SESSION = 25

/** How long ending the kept sessions may take when the dashboard closes. */
const END_SESSIONS_TIMEOUT_MS = 10_000

/** The parts of a `@wdio/local-runner` worker the pool drives. */
export interface RunnerWorker {
  cid: string
  sessionId?: string
  isBusy: boolean
  /** Its config, with the driver connection the session reported when it started. */
  config: Record<string, unknown>
  postMessage(command: string, args: Record<string, unknown>): Promise<void>
  kill(signal?: string): void
  on(event: 'message', listener: (message: { name?: string }) => void): unknown
  off(event: 'message', listener: (message: { name?: string }) => void): unknown
  once(event: 'exit', listener: (exit: { exitCode?: number }) => void): unknown
}

export interface Runner {
  initialize(): Promise<void>
  run(options: {
    cid: string
    command: string
    configFile: string
    args: Record<string, unknown>
    caps: WebdriverIO.Capabilities
    specs: string[]
    execArgv: string[]
    retries: number
  }): Promise<RunnerWorker>
}

type RunnerConfig = Record<string, unknown> & {
  runnerEnv?: Record<string, string>
  execArgv?: string[]
}

/**
 * The ES module entry of a package installed for the file `from`, found as Node's loader finds it: in the nearest
 * `node_modules` above it. `@wdio/local-runner` exports an `import` entry only, which `require.resolve` cannot see.
 */
export function resolveModuleEntry(
  from: string,
  name: string
): string | undefined {
  for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
    const root = path.join(dir, 'node_modules', name)
    const manifest = path.join(root, 'package.json')
    if (fs.existsSync(manifest)) {
      const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8')) as {
        exports?: { '.'?: { import?: string } | string }
        main?: string
      }
      const entry = pkg.exports?.['.']
      const file =
        (typeof entry === 'string' ? entry : entry?.import) ?? pkg.main
      return file ? path.join(root, file) : undefined
    }
    if (path.dirname(dir) === dir) {
      return undefined
    }
  }
}

/** Loads the local runner the project itself uses, from beside its config file. */
async function loadLocalRunner(
  configFile: string,
  config: RunnerConfig
): Promise<Runner> {
  const entry = resolveModuleEntry(configFile, '@wdio/local-runner')
  if (!entry) {
    throw new Error(`@wdio/local-runner is not installed for ${configFile}`)
  }
  // Typed by the parts used: the package is the project's, not this service's dependency.
  const { default: LocalRunner } = (await import(
    pathToFileURL(entry).href
  )) as { default: new (options: object, config: RunnerConfig) => Runner }
  const runner = new LocalRunner({}, config)
  await runner.initialize()
  return runner
}

/** What a worker needs to attach to the session: its id and the driver it lives on, as WebdriverIO's watch mode passes them. */
function attachArgs(worker: RunnerWorker): Record<string, unknown> {
  const {
    baseUrl,
    hostname,
    path: urlPath,
    port,
    protocol,
    automationProtocol
  } = worker.config
  return {
    sessionId: worker.sessionId,
    baseUrl,
    hostname,
    path: urlPath,
    port,
    protocol,
    automationProtocol
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1'])

/** The headers the session's own requests carried: the config's `headers`, and a grid's `user` / `key`. */
function driverHeaders(
  connection: Record<string, unknown>
): Record<string, string> {
  const { user, key, headers } = connection
  const configured =
    headers && typeof headers === 'object'
      ? Object.fromEntries(
          Object.entries(headers).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string'
          )
        )
      : {}
  return typeof user === 'string' && typeof key === 'string'
    ? {
        ...configured,
        Authorization: `Basic ${Buffer.from(`${user}:${key}`).toString('base64')}`
      }
    : configured
}

/**
 * Whether WebdriverIO starts the session's driver itself: only when its options name no driver to connect to, the
 * rule `definesRemoteDriver` in @wdio/utils applies (not exported). A driver the user started is not this service's
 * to stop.
 */
export function startsOwnDriver(options: Record<string, unknown>): boolean {
  const { protocol, hostname, port, path: basePath, user, key } = options
  const remote =
    (Boolean(protocol) && protocol !== 'http') ||
    (Boolean(hostname) && hostname !== 'localhost') ||
    Boolean(port) ||
    (Boolean(basePath) && basePath !== '/') ||
    Boolean(user && key)
  return !remote
}

/**
 * Ends a kept session on its driver with WebDriver's Delete Session, then, when WebdriverIO started that driver
 * (`stopDriver`), stops it: it outlives the worker that started it, which is what kept the session open. ChromeDriver
 * and EdgeDriver answer `/shutdown`; a remote grid or a driver the user runs is never sent it, and a driver without
 * the endpoint keeps running.
 */
export async function endKeptSession(
  connection: Record<string, unknown>,
  sessionId: string,
  stopDriver: boolean
): Promise<void> {
  const { hostname, port, protocol, path: basePath } = connection
  if (typeof hostname !== 'string' || !port) {
    return
  }
  const headers = driverHeaders(connection)
  const host = hostname.includes(':') ? `[${hostname}]` : hostname
  const base =
    typeof basePath === 'string' ? basePath.replace(/\/?$/, '/') : '/'
  const root = `${typeof protocol === 'string' ? protocol : 'http'}://${host}:${String(port)}${base}`
  try {
    const response = await fetch(`${root}session/${sessionId}`, {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(5000)
    })
    // 404: the session had already gone.
    if (!response.ok && response.status !== 404) {
      log.warn(
        `kept session ${sessionId} may still be open: its driver answered ${response.status}`
      )
    }
    if (stopDriver && LOCAL_HOSTS.has(hostname)) {
      await fetch(`${root}shutdown`, { signal: AbortSignal.timeout(2000) })
    }
  } catch (error) {
    // A driver that has already gone, or has no `/shutdown`, needs nothing more.
    log.debug(`kept session ${sessionId} not ended: ${errorMessage(error)}`)
  }
}

interface Slot {
  worker: RunnerWorker
  reruns: number
}

export class WarmReruns implements WarmRerunHandler {
  #config: RunnerConfig
  #baseEnv: Record<string, string>
  #configFile: string
  #capability: WebdriverIO.Capabilities
  #load: (configFile: string, config: RunnerConfig) => Promise<Runner>
  #runner?: Promise<Runner>
  #slots = new Map<string, Slot>()
  #started = 0
  /** Counts stops and shutdowns, so a rerun still starting when one came does not start after it. */
  #stops = 0
  /** Read from the user's config before any worker fills in the driver it started. */
  #ownsDriver: boolean

  constructor(
    config: RunnerConfig,
    configFile: string,
    capability: WebdriverIO.Capabilities,
    load = loadLocalRunner
  ) {
    // `watch` keeps a worker's session open when it exits, and has the runner end it on shutdown.
    this.#config = { ...config, watch: true }
    this.#baseEnv = { ...config.runnerEnv }
    this.#configFile = configFile
    this.#capability = capability
    this.#load = load
    this.#ownsDriver = startsOwnDriver({
      ...config,
      ...(capability as Record<string, unknown>)
    })
  }

  async run(
    { specFile, args, env }: WarmRerunRequest,
    onEarlyExit: (reason: string) => void,
    onEnd?: (exit: string) => void
  ): Promise<boolean> {
    let slot = this.#slots.get(specFile)
    if (slot?.worker.isBusy) {
      return false
    }
    if (slot && (!slot.worker.sessionId || slot.reruns >= RERUNS_PER_SESSION)) {
      this.#end(specFile, slot)
      slot = undefined
    }
    const runArgs = { ...args, watch: true }
    if (slot) {
      await this.#attach(specFile, slot, runArgs, env, onEarlyExit, onEnd)
    } else {
      await this.#start(specFile, runArgs, env, onEarlyExit, onEnd)
    }
    // Taken even when a stop came while it started: a stopped rerun must not be spawned cold either.
    return true
  }

  /** Runs a rerun in a worker that attaches to the spec's kept session. */
  async #attach(
    specFile: string,
    slot: Slot,
    runArgs: Record<string, unknown>,
    env: Record<string, string>,
    onEarlyExit: (reason: string) => void,
    onEnd?: (exit: string) => void
  ): Promise<void> {
    slot.reruns++
    // Read from the worker's own config when it forks, which every rerun does (the runner replaced the shared config
    // with a copy when the session started): this rerun's variables reach this rerun only, marked as one that
    // attaches, which the service resets first.
    slot.worker.config.runnerEnv = {
      ...this.#baseEnv,
      ...env,
      [RUNNER_ENV.WARM_RERUN]: '1',
      [RUNNER_ENV.KEPT_SESSION]: '1'
    }
    this.#watchRun(specFile, slot.worker, onEarlyExit, onEnd)
    await slot.worker.postMessage('run', {
      ...runArgs,
      ...attachArgs(slot.worker)
    })
  }

  /** Runs a spec's first rerun in a worker of its own, whose session is kept for the reruns after it. */
  async #start(
    specFile: string,
    runArgs: Record<string, unknown>,
    env: Record<string, string>,
    onEarlyExit: (reason: string) => void,
    onEnd?: (exit: string) => void
  ): Promise<void> {
    const stops = this.#stops
    this.#config.runnerEnv = {
      ...this.#baseEnv,
      ...env,
      [RUNNER_ENV.KEPT_SESSION]: '1'
    }
    // A runner that failed to load is tried again on the next rerun rather than failing every one after it.
    this.#runner ??= this.#load(this.#configFile, this.#config).catch(
      (error: unknown) => {
        this.#runner = undefined
        throw error
      }
    )
    const runner = await this.#runner
    if (this.#stops !== stops) {
      return
    }
    const worker = await runner.run({
      cid: `0-warm-${this.#started++}`,
      command: 'run',
      configFile: this.#configFile,
      args: runArgs,
      caps: this.#capability,
      specs: [pathToFileURL(specFile).href],
      execArgv: this.#config.execArgv ?? [],
      retries: 0
    })
    if (this.#stops !== stops) {
      worker.kill()
      return
    }
    this.#slots.set(specFile, { worker, reruns: 1 })
    this.#watchRun(specFile, worker, onEarlyExit, onEnd)
  }

  /**
   * A run that ends before its session starts could not open or reach the spec's browser (it closed, or its driver
   * went): the slot is dropped and its session ended, so the spec's next rerun starts a fresh one, and the dashboard is told.
   */
  #watchRun(
    specFile: string,
    worker: RunnerWorker,
    onEarlyExit: (reason: string) => void,
    onEnd?: (exit: string) => void
  ): void {
    let started = false
    let cleaned = false
    const onMessage = (message: { name?: string }) => {
      started ||= message?.name === 'sessionStarted'
      cleaned ||= message?.name === KEPT_SESSION_CLEAN
    }
    worker.on('message', onMessage)
    worker.once('exit', ({ exitCode }) => {
      worker.off('message', onMessage)
      const slot = this.#slots.get(specFile)
      if (slot?.worker !== worker) {
        return
      }
      if (!started) {
        // An attaching rerun that failed still leaves the kept browser open, and nothing would find it after this.
        void this.#end(specFile, slot)
        onEarlyExit(
          `Rerun exited before its browser session started (exit code ${String(exitCode)})`
        )
        return
      }
      onEnd?.(`exit code ${String(exitCode)}`)
      if (!cleaned) {
        // Killed, crashed or failed in its end-of-run hook: the session may still hold what the run set up, such as a network intercept.
        log.warn(
          `rerun of ${specFile} ended before cleaning up its browser session, so the next rerun starts a fresh one`
        )
        void this.#end(specFile, slot)
      }
    })
  }

  stop(): void {
    this.#stops++
    for (const [specFile, slot] of this.#slots) {
      if (slot.worker.isBusy) {
        slot.worker.kill()
        void this.#end(specFile, slot)
      }
    }
  }

  /** Ends every kept session, for when the dashboard closes. */
  async shutdown(): Promise<void> {
    this.#stops++
    const ended = [...this.#slots].map(([specFile, slot]) =>
      this.#end(specFile, slot)
    )
    await Promise.race([
      Promise.all(ended),
      new Promise((resolve) => setTimeout(resolve, END_SESSIONS_TIMEOUT_MS))
    ])
  }

  /** Forgets a spec's session and ends it on its driver. */
  async #end(specFile: string, { worker }: Slot): Promise<void> {
    this.#slots.delete(specFile)
    if (worker.sessionId) {
      await endKeptSession(worker.config, worker.sessionId, this.#ownsDriver)
    }
  }
}
