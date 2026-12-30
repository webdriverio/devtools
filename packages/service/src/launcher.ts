import path from 'node:path'
import http from 'node:http'
import { remote } from 'webdriverio'
import {
  announceRunPlan,
  setWarmRerunHandler,
  start
} from '@wdio/devtools-backend'
import logger from '@wdio/logger'
import {
  assertDevToolsMode,
  assertParallel,
  DEFAULT_PARALLEL,
  REUSE_ENV,
  RUNNER_ENV,
  startsBackend,
  liveMcpLines
} from '@wdio/devtools-shared'
import { resolveRunId, say } from '@wdio/devtools-core'
import { DEFAULT_LAUNCH_CAPS } from './constants.js'
import { keepExitCodeOnInterrupt } from './exit-code.js'
import { OTEL_SPECIFIER, pushRunManifests } from './otel-push.js'
import { resolveServiceOutputDir, type OutputDirConfig } from './output-dir.js'
import { configPathFromArgv, detectInvocationSpecs } from './invocation-args.js'
import { splitIntoGroups } from './rerun-groups.js'
import { planRun, type RunFilesConfig } from './run-files.js'
import type { ServiceOptions, ExtendedCapabilities } from './types.js'
import { WarmReruns } from './warm-reruns.js'

const log = logger('@wdio/devtools-service:Launcher')
// The push outcome must reach the terminal; launcher logger output did not in a real run.
const otelLog = {
  info: (message: string) => console.log(`[devtools] ${message}`),
  warn: (message: string) => console.warn(`[devtools] ${message}`)
}

// On rerun the original CLI process still owns its port-binding services;
// swallow EADDRINUSE so other services' onPrepare don't fail loudly.
if (process.env[REUSE_ENV.REUSE] === '1') {
  const originalListen = http.Server.prototype.listen
  http.Server.prototype.listen = function patchedListen(
    this: http.Server,
    ...args: unknown[]
  ): http.Server {
    const originalEmit = this.emit.bind(this)
    this.emit = (event: string, ...emitArgs: unknown[]) => {
      if (
        event === 'error' &&
        (emitArgs[0] as { code?: string })?.code === 'EADDRINUSE'
      ) {
        log.warn(
          `Suppressed EADDRINUSE on rerun (port ${String(args[0])}); reusing existing server from the originating CLI process`
        )
        this.emit = originalEmit
        process.nextTick(() => originalEmit('listening'))
        return true
      }
      return originalEmit(event, ...emitArgs)
    }
    return originalListen.apply(this, args as never) as http.Server
  }
}

export class DevToolsAppLauncher {
  #options: ServiceOptions
  #browser?: WebdriverIO.Browser
  #startedAtMs = 0
  /** The dashboard window opening; the run does not wait for it. */
  #windowOpening?: Promise<void>
  #warmReruns?: WarmReruns

  constructor(options: ServiceOptions) {
    assertDevToolsMode(options.mode)
    assertParallel(options.parallel)
    this.#options = options
  }

  #captureRerunEnv(): void {
    const detectedConfig = configPathFromArgv()
    if (detectedConfig && !process.env[RUNNER_ENV.WDIO_CONFIG]) {
      process.env[RUNNER_ENV.WDIO_CONFIG] = detectedConfig
      log.info(`Detected config for reruns: ${detectedConfig}`)
    }
    if (!process.env[RUNNER_ENV.WDIO_INITIAL_SPECS]) {
      const detectedSpecs = detectInvocationSpecs()
      if (detectedSpecs.length) {
        process.env[RUNNER_ENV.WDIO_INITIAL_SPECS] = detectedSpecs.join(
          path.delimiter
        )
        log.info(
          `Detected initial specs for Run All: ${detectedSpecs.join(', ')}`
        )
      }
    }
  }

  async onPrepare(config: WebdriverIO.Config, caps: ExtendedCapabilities[]) {
    this.#startedAtMs = Date.now()
    // Stamped here, in the launcher, because workers inherit its environment:
    // every worker this run forks then reports the same run id, which is what
    // stops the backend reading the next spec's worker as a new run.
    resolveRunId()
    const mode = this.#options.mode ?? 'live'
    if (!startsBackend(mode)) {
      log.info(`${mode} mode — skipping backend and Chrome window`)
      return
    }
    try {
      this.#captureRerunEnv()
      // Kept for the reruns, whose own `maxInstances` is what the dashboard asked for.
      process.env[RUNNER_ENV.PARALLEL] ??= String(
        this.#options.parallel ??
          Math.min(DEFAULT_PARALLEL, config?.maxInstances ?? DEFAULT_PARALLEL)
      )
      const reusePort = process.env[REUSE_ENV.PORT]
      const reuseHost =
        process.env[REUSE_ENV.HOST] || this.#options.hostname || 'localhost'
      if (process.env[REUSE_ENV.REUSE] === '1' && reusePort) {
        log.info(
          `Reusing existing DevTools app at http://${reuseHost}:${reusePort}`
        )
        this.#updateCapabilities(caps, {
          port: Number(reusePort),
          hostname: reuseHost
        })
        splitIntoGroups(caps, config as RunFilesConfig | undefined)
        return
      }
      const { port } = await start({
        port: this.#options.port,
        hostname: this.#options.hostname,
        mcp: this.#options.mcp
      })
      if (!port) {
        return console.log(`Failed to start server on port ${port}`)
      }
      // Written past the logger, so a config's `logLevel: 'warn'` cannot hide how to connect an AI.
      if (this.#options.mcp) {
        process.stdout.write(
          `${liveMcpLines(this.#options.hostname, port).join('\n')}\n`
        )
      }
      this.#updateCapabilities(caps, {
        port,
        hostname: this.#options.hostname || 'localhost'
      })
      this.#registerWarmReruns(config, caps)
      // The parsed config also holds the command line's `spec`, `suite` and `shard`, which its type leaves out.
      const plan = planRun(config as RunFilesConfig | undefined, caps)
      if (plan) {
        announceRunPlan(plan)
      }
      // The backend keeps what the workers send until the window connects, so the tests start without waiting for Chrome.
      this.#windowOpening = this.#openWindow(port)
    } catch (err) {
      console.error(err)
    }
  }

  async #openWindow(port: number): Promise<void> {
    try {
      this.#browser = await remote({
        capabilities: {
          ...DEFAULT_LAUNCH_CAPS,
          ...this.#options.devtoolsCapabilities
        }
      })
      await this.#browser.url(`http://localhost:${port}`)
    } catch (err) {
      console.error(err)
    }
  }

  /** Runs the dashboard's reruns in a kept session where every rerun of this run can: one capability, the local runner. */
  #registerWarmReruns(
    config: WebdriverIO.Config | undefined,
    caps: ExtendedCapabilities[]
  ) {
    const configFile = process.env[RUNNER_ENV.WDIO_CONFIG]
    const runner = [config?.runner ?? 'local'].flat()[0]
    if (
      this.#options.warmReruns === false ||
      !config ||
      !configFile ||
      runner !== 'local' ||
      !Array.isArray(caps) ||
      caps.length !== 1
    ) {
      return
    }
    // The config object WebdriverIO passes is the parsed one; the cast names what the runner reads from it.
    this.#warmReruns = new WarmReruns(
      config as unknown as Record<string, unknown>,
      configFile,
      caps[0]
    )
    setWarmRerunHandler(this.#warmReruns)
  }

  async onComplete(
    exitCode: number,
    config: OutputDirConfig,
    _capabilities?: unknown,
    results?: { finished: number }
  ) {
    announceRunPlan({})
    await this.#pushOtel(config)
    await this.#windowOpening
    if (this.#browser) {
      logger.setLevel('webdriver', 'warn')
      say('Tests are done. Close the dashboard window to finish.')
      // WebdriverIO reports a start-up error only after this hook, and passes 0 meanwhile; a run that finished no spec keeps the interrupt's failure.
      const stopKeepingExitCode = keepExitCodeOnInterrupt(
        exitCode || (results?.finished === 0 ? 1 : 0)
      )
      while (true) {
        try {
          await this.#browser.getTitle()
          await new Promise((res) => setTimeout(res, 1000))
        } catch {
          say(
            exitCode
              ? 'Dashboard closed. Tests failed, so this run ends with an error code.'
              : 'Dashboard closed.'
          )
          break
        }
      }
      stopKeepingExitCode()
      try {
        await this.#browser.deleteSession()
      } catch (err) {
        log.warn(
          'Session already closed or could not be deleted:',
          (err as Error).message
        )
      }
    }
    // The dashboard is gone, so nothing reruns in the sessions kept for it.
    setWarmRerunHandler(undefined)
    await this.#warmReruns?.shutdown()
  }

  async #pushOtel(config: OutputDirConfig) {
    const otel = this.#options.otel
    if (otel === undefined) {
      return
    }
    const mode = this.#options.mode ?? 'live'
    if (startsBackend(mode)) {
      log.warn('otel is ignored in live mode; use trace or telemetry')
      return
    }
    if (mode === 'telemetry' && otel.traceZips) {
      log.warn('telemetry mode writes no zips, so otel.traceZips has no effect')
    }
    await pushRunManifests({
      dir: resolveServiceOutputDir(config),
      runId: process.env[RUNNER_ENV.RUN_ID] ?? '',
      startedAtMs: this.#startedAtMs,
      options: otel,
      load: () => import(/* @vite-ignore */ OTEL_SPECIFIER),
      log: otelLog
    })
  }

  #updateCapabilities(
    caps: ExtendedCapabilities[],
    devtoolsApp: { port: number; hostname?: string }
  ) {
    // Inherited by every worker this launcher forks, which is all a watch-mode rerun's worker has to find it by.
    process.env[RUNNER_ENV.DASHBOARD_HOST] = devtoolsApp.hostname || 'localhost'
    process.env[RUNNER_ENV.DASHBOARD_PORT] = String(devtoolsApp.port)
    /**
     * we don't support multiremote yet
     */
    if (!Array.isArray(caps)) {
      return
    }

    for (const cap of caps) {
      cap['wdio:devtoolsOptions'] = {
        port: devtoolsApp.port,
        hostname: devtoolsApp.hostname || 'localhost'
      }
    }
  }
}
