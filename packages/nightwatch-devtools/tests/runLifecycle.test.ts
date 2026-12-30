import type * as childProcess from 'node:child_process'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as core from '@wdio/devtools-core'
import { closeDashboardWindow, findChromeBinary } from '@wdio/devtools-core'
import { dashboardIsOpen, start, stop } from '@wdio/devtools-backend'
import {
  openDashboardWindow,
  runPluginBefore,
  waitForDashboardClose,
  type PluginBeforeCtx,
  type RunLifecycleCtx
} from '../src/run-lifecycle.js'

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof childProcess>()),
  spawn: vi.fn()
}))
vi.mock('@wdio/devtools-core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  findChromeBinary: vi.fn(),
  closeDashboardWindow: vi.fn()
}))
vi.mock('@wdio/devtools-backend', () => ({
  announceRunPlan: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  dashboardIsOpen: vi.fn(() => false)
}))

const URL = 'http://localhost:3000'

const fakeChrome = () =>
  Object.assign(new EventEmitter(), {
    exitCode: null,
    signalCode: null,
    kill: vi.fn()
  })

describe('the dashboard window', () => {
  // Only the window is read or written here; the managers and reporter are irrelevant.
  const newCtx = () => ({ dashboard: undefined }) as unknown as RunLifecycleCtx
  let chrome: ReturnType<typeof fakeChrome>

  beforeEach(() => {
    chrome = fakeChrome()
    vi.mocked(spawn).mockReturnValue(chrome as never)
    vi.mocked(findChromeBinary).mockReturnValue('/opt/chrome')
    vi.spyOn(process, 'exit').mockReturnValue(undefined as never)
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  })

  const profiles = () =>
    vi
      .mocked(spawn)
      .mock.calls.map(([, args]) => args[0].replace('--user-data-dir=', ''))

  afterEach(() => {
    for (const profile of profiles()) {
      fs.rmSync(profile, { recursive: true, force: true })
    }
    vi.restoreAllMocks()
    vi.clearAllMocks()
    process.removeAllListeners('SIGINT')
    process.removeAllListeners('SIGTERM')
  })

  it('opens in a Chrome of its own', () => {
    const ctx = newCtx()
    openDashboardWindow(ctx, URL, new Promise(() => {}))
    expect(spawn).toHaveBeenCalledWith(
      '/opt/chrome',
      expect.arrayContaining([
        expect.stringContaining('--user-data-dir='),
        URL
      ]),
      { stdio: 'ignore' }
    )
  })

  // Regression: the backend was left running, so a machine with no Chrome never ended the run.
  it('ends the run when there is no Chrome and nobody opened the dashboard', async () => {
    vi.mocked(findChromeBinary).mockReturnValue(null)
    const ctx = newCtx()
    openDashboardWindow(ctx, URL, new Promise(() => {}))
    await waitForDashboardClose(ctx)
    expect(stop).toHaveBeenCalled()
  })

  it('waits for a dashboard the user opened when there is no Chrome', async () => {
    vi.mocked(findChromeBinary).mockReturnValue(null)
    vi.mocked(dashboardIsOpen).mockReturnValueOnce(true)
    const ctx = newCtx()
    let close = () => {}
    openDashboardWindow(ctx, URL, new Promise((resolve) => (close = resolve)))
    const waiting = waitForDashboardClose(ctx)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(stop).not.toHaveBeenCalled()
    close()
    await waiting
    expect(stop).toHaveBeenCalled()
  })

  it('leaves alone a backend another process started', async () => {
    await waitForDashboardClose(newCtx())
    expect(stop).not.toHaveBeenCalled()
  })

  it.each([
    ['its last page is closed', (close: () => void) => close()],
    ['Chrome exits', () => chrome.emit('exit')],
    ['Ctrl-C is pressed', () => process.emit('SIGINT')]
  ])('ends the run with its own result when %s', async (_how, end) => {
    const ctx = newCtx()
    let close = () => {}
    openDashboardWindow(ctx, URL, new Promise((resolve) => (close = resolve)))
    const waiting = waitForDashboardClose(ctx)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(stop).not.toHaveBeenCalled()
    end(close)
    await waiting
    expect(stop).toHaveBeenCalled()
    // Regression: it ended with 0, so a run with failed tests reported success.
    expect(process.exit).not.toHaveBeenCalled()
  })

  // Regression: each live run left its Chrome profile, tens of megabytes, in the temp folder.
  it('closes its Chrome and removes the profile however the process ends', () => {
    const before = process.listeners('exit')
    openDashboardWindow(newCtx(), URL, new Promise(() => {}))
    const [onExit] = process
      .listeners('exit')
      .filter((listener) => !before.includes(listener))
    onExit(0)
    expect(chrome.kill).toHaveBeenCalled()
    expect(closeDashboardWindow).toHaveBeenCalledWith(
      path.basename(profiles()[0])
    )
  })
})

// Regression: Run all ran every spec in the config, because the backend never learned what the run selected.
describe('runPluginBefore', () => {
  const argv = [...process.argv]
  const env = { ...process.env }
  const pkg = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'nw-cli-')),
    'nightwatch'
  )
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"nightwatch"}')
  fs.writeFileSync(path.join(pkg, 'bin', 'nightwatch'), '')
  const nightwatchBin = path.join(pkg, 'bin', 'nightwatch')

  afterEach(() => {
    process.argv = [...argv]
    process.env = { ...env }
  })

  const ctx = () =>
    ({
      options: { hostname: 'localhost', port: 39417, mode: 'live' },
      setConfigPath: vi.fn(),
      openDashboardAt: vi.fn(),
      handleReuse: vi.fn(),
      plugin: {}
    }) as unknown as PluginBeforeCtx

  it('hands the backend the selection the Nightwatch CLI was launched with', async () => {
    delete process.env.DEVTOOLS_APP_REUSE
    delete process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS
    process.argv = ['/usr/bin/node', nightwatchBin, '--tag', 'smoke']
    // Stops the run at start(), which comes after the selection is stamped.
    vi.mocked(start).mockRejectedValueOnce(new Error('stop here'))
    await expect(runPluginBefore(ctx())).rejects.toThrow('stop here')
    expect(
      JSON.parse(process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS ?? '[]')
    ).toEqual(['--tag', 'smoke'])
  })

  // Regression: a bare run kept an inherited selection, so Run all replayed someone else's specs.
  it('clears an inherited selection when this run selects nothing', async () => {
    delete process.env.DEVTOOLS_APP_REUSE
    process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS = '["/old/tests/login.js"]'
    process.argv = ['/usr/bin/node', nightwatchBin, '--config', 'nw.conf.js']
    vi.mocked(start).mockRejectedValueOnce(new Error('stop here'))
    await expect(runPluginBefore(ctx())).rejects.toThrow('stop here')
    expect(process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS).toBeUndefined()
  })

  // Regression: Run all spawned from the config's folder, so `--test tests/a.js` resolved against the wrong directory.
  it('records the launch directory for Run all, keeping one the user set', async () => {
    delete process.env.DEVTOOLS_APP_REUSE
    delete process.env.DEVTOOLS_RUNNER_CWD
    process.argv = ['/usr/bin/node', nightwatchBin, '--test', 'tests/a.js']
    vi.mocked(start).mockRejectedValueOnce(new Error('stop here'))
    await expect(runPluginBefore(ctx())).rejects.toThrow('stop here')
    expect(process.env.DEVTOOLS_RUNNER_CWD).toBe(process.cwd())

    process.env.DEVTOOLS_RUNNER_CWD = '/chosen/dir'
    vi.mocked(start).mockRejectedValueOnce(new Error('stop here'))
    await expect(runPluginBefore(ctx())).rejects.toThrow('stop here')
    expect(process.env.DEVTOOLS_RUNNER_CWD).toBe('/chosen/dir')
    delete process.env.DEVTOOLS_RUNNER_CWD
  })

  it('opens the dashboard, told by the backend once none is open any more', async () => {
    delete process.env.DEVTOOLS_APP_REUSE
    vi.mocked(start).mockResolvedValueOnce({ port: 39417 } as never)
    const liveCtx = ctx()
    await runPluginBefore(liveCtx)
    const [url, closed] = vi.mocked(liveCtx.openDashboardAt).mock.calls[0]
    expect(url).toBe('http://localhost:39417')
    vi.mocked(start).mock.lastCall![0]!.idleExit!.onIdle()
    await expect(closed).resolves.toBeUndefined()
  }, 1000)

  it('tells the test workers which run, dashboard and config are theirs', async () => {
    delete process.env.DEVTOOLS_APP_REUSE
    delete process.env.DEVTOOLS_RUN_ID
    const config = path.join(pkg, 'nw.conf.js')
    fs.writeFileSync(config, '')
    process.argv = ['/usr/bin/node', nightwatchBin, '--config', config]
    vi.mocked(start).mockResolvedValueOnce({ port: 39419 } as never)
    await runPluginBefore(ctx())
    expect(process.env).toMatchObject({
      DEVTOOLS_RUN_ID: expect.any(String),
      DEVTOOLS_APP_REUSE: '1',
      DEVTOOLS_APP_HOST: 'localhost',
      DEVTOOLS_APP_PORT: '39419'
    })

    // A worker thread has its environment and none of its arguments.
    process.argv = ['/usr/bin/node', 'task.js']
    vi.mocked(start).mockClear()
    const worker = ctx()
    await runPluginBefore(worker)
    expect(worker.handleReuse).toHaveBeenCalled()
    expect(worker.setConfigPath).toHaveBeenCalledWith(config)
    expect(start).not.toHaveBeenCalled()
  })

  it('starts the backend with the dashboard tools on and prints how to connect an AI, past the logger', async () => {
    delete process.env.DEVTOOLS_APP_REUSE
    vi.mocked(start).mockClear()
    vi.mocked(start).mockResolvedValueOnce({ port: 39418 } as never)
    const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    const mcpCtx = {
      ...ctx(),
      options: { hostname: 'localhost', port: 39417, mode: 'live', mcp: true }
    } as unknown as PluginBeforeCtx
    await runPluginBefore(mcpCtx)
    const printed = written.mock.calls.map(([text]) => String(text)).join('')
    written.mockRestore()
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ mcp: true }))
    expect(printed).toContain(
      'claude mcp add wdio-devtools -- npx -y -p @wdio/devtools-backend devtools-mcp'
    )
    expect(printed).toContain('http://localhost:39418/mcp')
  })

  it('starts no backend in telemetry mode', async () => {
    delete process.env.DEVTOOLS_APP_REUSE
    vi.mocked(start).mockClear()
    const telemetryCtx = {
      ...ctx(),
      options: { hostname: 'localhost', port: 39417, mode: 'telemetry' }
    } as unknown as PluginBeforeCtx
    await runPluginBefore(telemetryCtx)
    expect(start).not.toHaveBeenCalled()
  })

  it('leaves the selection to the run that started the backend when it is a rerun', async () => {
    process.env.DEVTOOLS_APP_REUSE = '1'
    process.env.DEVTOOLS_APP_HOST = 'localhost'
    process.env.DEVTOOLS_APP_PORT = '3000'
    delete process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS
    process.argv = ['/usr/bin/node', nightwatchBin, '--testcase', 'one test']
    await runPluginBefore(ctx())
    expect(process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS).toBeUndefined()
  })
})
