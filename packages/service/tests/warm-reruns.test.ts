import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { KEPT_SESSION_CLEAN } from '@wdio/devtools-shared'

import {
  RERUNS_PER_SESSION,
  WarmReruns,
  endKeptSession,
  resolveModuleEntry,
  startsOwnDriver,
  type Runner,
  type RunnerWorker
} from '../src/warm-reruns.js'

const SPEC = '/project/specs/login.e2e.ts'
const CONFIG_FILE = '/project/wdio.conf.ts'
const CAPABILITY = { browserName: 'chrome' }
const CONNECTION = {
  hostname: 'localhost',
  port: 9515,
  path: '/',
  protocol: 'http',
  baseUrl: 'https://example.com',
  automationProtocol: 'webdriver'
}

type FakeWorker = RunnerWorker & EventEmitter

/** A worker whose run reports its session start and exits, as the local runner's does, when `ends` is called. */
function fakeWorker(sessionId?: string): FakeWorker {
  return Object.assign(new EventEmitter(), {
    cid: '0-warm-0',
    sessionId,
    isBusy: false,
    config: { ...CONNECTION },
    postMessage: vi.fn(async () => undefined),
    kill: vi.fn()
  }) as FakeWorker
}

/** A run that started its session reports it clean at the end, as the service's end-of-run hook does, unless `cleaned` is false. */
const ends = (
  worker: FakeWorker,
  { started, cleaned = started }: { started: boolean; cleaned?: boolean }
) => {
  if (started) {
    worker.emit('message', { name: 'sessionStarted' })
  }
  if (cleaned) {
    worker.emit('message', { name: KEPT_SESSION_CLEAN })
  }
  worker.emit('exit', { exitCode: started ? 1 : 0 })
}

const onEarlyExit = vi.fn()

function setup(worker = fakeWorker('session-1')) {
  const runner: Runner = {
    initialize: vi.fn(async () => undefined),
    run: vi.fn(async () => worker)
  }
  const load = vi.fn(async () => runner)
  const warm = new WarmReruns(
    { runnerEnv: { BASE: '1' }, execArgv: ['--inspect'] },
    CONFIG_FILE,
    CAPABILITY,
    load
  )
  return { warm, runner, load, worker }
}

const request = (env: Record<string, string> = {}) => ({
  specFile: SPEC,
  args: { mochaOpts: { grep: 'signs in' } },
  env
})

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(null, { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('WarmReruns', () => {
  beforeEach(() => {
    onEarlyExit.mockClear()
  })

  it('marks only a rerun that attaches, which the service resets first', async () => {
    let runnerConfig: { runnerEnv?: Record<string, string> } = {}
    const worker = fakeWorker('session-1')
    const envs: unknown[] = []
    const runner: Runner = {
      initialize: vi.fn(async () => undefined),
      run: vi.fn(async () => {
        envs.push(runnerConfig.runnerEnv)
        return worker
      })
    }
    // The runner replaces the worker's config with a copy once its session starts, and a re-fork reads that copy.
    vi.mocked(worker.postMessage).mockImplementation(async () => {
      envs.push(worker.config.runnerEnv)
    })
    const warm = new WarmReruns({}, CONFIG_FILE, CAPABILITY, async (_, c) => {
      runnerConfig = c
      return runner
    })

    await warm.run(request(), onEarlyExit)
    await warm.run(request(), onEarlyExit)

    expect(envs).toEqual([
      { DEVTOOLS_KEPT_SESSION: '1' },
      { DEVTOOLS_WARM_RERUN: '1', DEVTOOLS_KEPT_SESSION: '1' }
    ])
  })

  it("drops a spec's kept session when a rerun ends before it started, and says so", async () => {
    const { warm, runner, worker } = setup()
    await warm.run(request(), onEarlyExit)
    ends(worker, { started: true })
    await warm.run(request(), onEarlyExit)

    ends(worker, { started: false })
    await warm.run(request(), onEarlyExit)

    expect(onEarlyExit).toHaveBeenCalledTimes(1)
    expect(onEarlyExit.mock.calls[0]![0]).toContain(
      'before its browser session started'
    )
    expect(runner.run).toHaveBeenCalledTimes(2)
  })

  it('ends the kept session of a rerun that failed to attach, so its browser is not left open', async () => {
    const { warm, worker } = setup()
    await warm.run(request(), onEarlyExit)
    ends(worker, { started: true })
    await warm.run(request(), onEarlyExit)

    ends(worker, { started: false })

    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:9515/session/session-1',
        expect.objectContaining({ method: 'DELETE' })
      )
    )
  })

  it('ends a kept session on a driver the user runs without stopping that driver', async () => {
    const worker = fakeWorker('session-1')
    const runner: Runner = {
      initialize: vi.fn(async () => undefined),
      run: vi.fn(async () => worker)
    }
    const warm = new WarmReruns(
      { hostname: 'localhost', port: 9515 },
      CONFIG_FILE,
      CAPABILITY,
      async () => runner
    )
    await warm.run(request(), onEarlyExit)

    await warm.shutdown()

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:9515/session/session-1',
      expect.objectContaining({ method: 'DELETE' })
    )
    expect(fetchMock).not.toHaveBeenCalledWith(
      'http://localhost:9515/shutdown',
      expect.anything()
    )
  })

  it('ends a kept session whose run ended without cleaning up, and starts the next rerun in a fresh one', async () => {
    const { warm, runner, worker } = setup()
    await warm.run(request(), onEarlyExit)
    ends(worker, { started: true })
    const onEnd = vi.fn()
    await warm.run(request(), onEarlyExit, onEnd)

    // Killed or crashed after its session started: its end-of-run hook never reported the session clean.
    ends(worker, { started: true, cleaned: false })
    expect(onEnd).toHaveBeenCalledExactlyOnceWith('exit code 1')
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:9515/session/session-1',
        expect.objectContaining({ method: 'DELETE' })
      )
    )
    await warm.run(request(), onEarlyExit)

    expect(runner.run).toHaveBeenCalledTimes(2)
    expect(onEarlyExit).not.toHaveBeenCalled()
  })

  it("starts a spec's first rerun in a worker of its own, keeping its session open when it exits", async () => {
    const { warm, runner } = setup()

    expect(await warm.run(request(), onEarlyExit)).toBe(true)

    expect(runner.run).toHaveBeenCalledWith({
      cid: '0-warm-0',
      command: 'run',
      configFile: CONFIG_FILE,
      args: { mochaOpts: { grep: 'signs in' }, watch: true },
      caps: CAPABILITY,
      specs: [pathToFileURL(SPEC).href],
      execArgv: ['--inspect'],
      retries: 0
    })
  })

  it('attaches every later rerun of the spec to its kept session and driver, as watch mode does', async () => {
    const { warm, runner, worker } = setup()
    await warm.run(request(), onEarlyExit)

    expect(await warm.run(request(), onEarlyExit)).toBe(true)

    expect(runner.run).toHaveBeenCalledTimes(1)
    expect(worker.postMessage).toHaveBeenCalledWith('run', {
      mochaOpts: { grep: 'signs in' },
      watch: true,
      sessionId: 'session-1',
      ...CONNECTION
    })
  })

  it("gives each rerun's worker that rerun's variables over the launcher's", async () => {
    let runnerConfig: { runnerEnv?: unknown } = {}
    let envAtFork: unknown
    const runner: Runner = {
      initialize: vi.fn(async () => undefined),
      // The worker forks inside `run`, reading the runner config's `runnerEnv` then.
      run: vi.fn(async () => {
        envAtFork = runnerConfig.runnerEnv
        return fakeWorker('s')
      })
    }
    const warm = new WarmReruns(
      { runnerEnv: { BASE: '1' } },
      CONFIG_FILE,
      CAPABILITY,
      async (_, config) => {
        runnerConfig = config
        return runner
      }
    )

    await warm.run(request({ DEVTOOLS_REPLAY_FROM: 'uid-1' }), onEarlyExit)

    expect(envAtFork).toEqual({
      BASE: '1',
      DEVTOOLS_REPLAY_FROM: 'uid-1',
      DEVTOOLS_KEPT_SESSION: '1'
    })
  })

  it('declines a rerun of a spec whose worker is still running', async () => {
    const { warm, worker } = setup()
    await warm.run(request(), onEarlyExit)
    worker.isBusy = true

    expect(await warm.run(request(), onEarlyExit)).toBe(false)
  })

  it(`ends a session after ${RERUNS_PER_SESSION} reruns and starts the next in a fresh one`, async () => {
    const { warm, runner } = setup()
    for (let i = 0; i < RERUNS_PER_SESSION; i++) {
      await warm.run(request(), onEarlyExit)
    }

    await warm.run(request(), onEarlyExit)

    expect(runner.run).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:9515/session/session-1',
      expect.objectContaining({ method: 'DELETE' })
    )
  })

  it('starts a fresh worker when the first run never reported a session', async () => {
    const { warm, runner } = setup(fakeWorker(undefined))
    await warm.run(request(), onEarlyExit)

    await warm.run(request(), onEarlyExit)

    expect(runner.run).toHaveBeenCalledTimes(2)
  })

  it('kills a running rerun on stop and ends its session on its driver', async () => {
    const { warm, worker } = setup()
    await warm.run(request(), onEarlyExit)
    worker.isBusy = true

    warm.stop()
    await vi.waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:9515/shutdown',
        expect.anything()
      )
    )

    expect(worker.kill).toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:9515/session/session-1',
      expect.objectContaining({ method: 'DELETE' })
    )
  })

  it('does not start a rerun stopped while its runner was still loading', async () => {
    const worker = fakeWorker('s')
    const runner: Runner = {
      initialize: vi.fn(async () => undefined),
      run: vi.fn(async () => worker)
    }
    let loaded: (runner: Runner) => void = () => {}
    const warm = new WarmReruns(
      {},
      CONFIG_FILE,
      CAPABILITY,
      () => new Promise((resolve) => (loaded = resolve))
    )

    const started = warm.run(request(), onEarlyExit)
    warm.stop()
    loaded(runner)

    expect(await started).toBe(true)
    expect(runner.run).not.toHaveBeenCalled()
  })

  it("kills a rerun's worker when a stop came while it was forking, and keeps no session for it", async () => {
    const worker = fakeWorker('s')
    let forked: (worker: RunnerWorker) => void = () => {}
    const runner: Runner = {
      initialize: vi.fn(async () => undefined),
      run: vi.fn(
        () => new Promise<RunnerWorker>((resolve) => (forked = resolve))
      )
    }
    const warm = new WarmReruns({}, CONFIG_FILE, CAPABILITY, async () => runner)

    const started = warm.run(request(), onEarlyExit)
    await vi.waitFor(() => expect(runner.run).toHaveBeenCalled())
    warm.stop()
    forked(worker)
    await started

    expect(worker.kill).toHaveBeenCalled()
    vi.mocked(runner.run).mockResolvedValue(fakeWorker('s2'))
    await warm.run(request(), onEarlyExit)
    expect(runner.run).toHaveBeenCalledTimes(2)
  })

  it('ends every kept session on shutdown', async () => {
    const { warm } = setup()
    await warm.run(request(), onEarlyExit)

    await warm.shutdown()

    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:9515/session/session-1',
      expect.objectContaining({ method: 'DELETE' })
    )
  })

  it('loads the runner again on the next rerun after it failed to load', async () => {
    const runner: Runner = {
      initialize: vi.fn(async () => undefined),
      run: vi.fn(async () => fakeWorker('s'))
    }
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error('not installed'))
      .mockResolvedValueOnce(runner)
    const warm = new WarmReruns({}, CONFIG_FILE, CAPABILITY, load)

    await expect(warm.run(request(), onEarlyExit)).rejects.toThrow(
      'not installed'
    )
    expect(await warm.run(request(), onEarlyExit)).toBe(true)
  })
})

describe('endKeptSession', () => {
  it('sends no /shutdown to a driver on another host, such as a grid', async () => {
    await endKeptSession(
      { hostname: 'grid.example.com', port: 4444, path: '/wd/hub' },
      's-1',
      true
    )

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://grid.example.com:4444/wd/hub/session/s-1',
      expect.objectContaining({ method: 'DELETE' })
    )
  })

  it("sends the grid's credentials and configured headers with the delete", async () => {
    await endKeptSession(
      {
        hostname: 'hub.example.com',
        port: 443,
        protocol: 'https',
        path: '/wd/hub',
        user: 'me',
        key: 'secret',
        headers: { 'x-team': 'qa' }
      },
      's-1',
      false
    )

    expect(fetchMock).toHaveBeenCalledWith(
      'https://hub.example.com:443/wd/hub/session/s-1',
      expect.objectContaining({
        method: 'DELETE',
        headers: {
          'x-team': 'qa',
          Authorization: `Basic ${Buffer.from('me:secret').toString('base64')}`
        }
      })
    )
  })

  it('sends no /shutdown to a local driver WebdriverIO did not start', async () => {
    await endKeptSession({ hostname: 'localhost', port: 9515 }, 's-1', false)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:9515/session/s-1',
      expect.objectContaining({ method: 'DELETE' })
    )
  })

  it('resolves when the driver refuses the delete, without stopping the run', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }))

    await expect(
      endKeptSession({ hostname: 'hub.example.com', port: 4444 }, 's-1', false)
    ).resolves.toBeUndefined()
  })

  it('swallows a driver that has already gone', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'))

    await expect(
      endKeptSession({ hostname: 'localhost', port: 9515 }, 's-1', true)
    ).resolves.toBeUndefined()
  })
})

describe('startsOwnDriver', () => {
  it('is true for options that name no driver, as WebdriverIO then starts one', () => {
    expect(startsOwnDriver({})).toBe(true)
    expect(
      startsOwnDriver({ protocol: 'http', hostname: 'localhost', path: '/' })
    ).toBe(true)
  })

  it.each([
    ['a port', { port: 9515 }],
    ['another host', { hostname: 'grid.example.com' }],
    ['another protocol', { protocol: 'https' }],
    ['another path', { path: '/wd/hub' }],
    ['cloud credentials', { user: 'me', key: 'secret' }]
  ])('is false for options naming %s', (_, options) => {
    expect(startsOwnDriver(options)).toBe(false)
  })
})

describe('resolveModuleEntry', () => {
  it("finds a package's ES module entry in the nearest node_modules above the file", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-reruns-'))
    try {
      const pkg = path.join(root, 'node_modules', '@wdio', 'local-runner')
      fs.mkdirSync(pkg, { recursive: true })
      fs.writeFileSync(
        path.join(pkg, 'package.json'),
        JSON.stringify({ exports: { '.': { import: './build/index.js' } } })
      )
      fs.mkdirSync(path.join(root, 'test'))

      expect(
        resolveModuleEntry(
          path.join(root, 'test', 'wdio.conf.ts'),
          '@wdio/local-runner'
        )
      ).toBe(path.join(pkg, 'build', 'index.js'))
      expect(
        resolveModuleEntry(path.join(root, 'wdio.conf.ts'), '@wdio/missing')
      ).toBeUndefined()
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
