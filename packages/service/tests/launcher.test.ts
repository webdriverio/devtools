import path from 'node:path'
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import * as exitCodes from '../src/exit-code.js'
import { DevToolsAppLauncher } from '../src/launcher.js'
import { pushRunManifests } from '../src/otel-push.js'
import type * as OtelPush from '../src/otel-push.js'
import {
  configPathFromArgv,
  detectInvocationSpecs
} from '../src/invocation-args.js'
import * as backend from '@wdio/devtools-backend'
import { remote } from 'webdriverio'
import logger from '@wdio/logger'

vi.mock('@wdio/devtools-backend', () => ({
  announceRunPlan: vi.fn(),
  start: vi.fn(),
  setWarmRerunHandler: vi.fn()
}))

vi.mock('webdriverio', () => ({
  remote: vi.fn()
}))

vi.mock('@wdio/logger', () => {
  const mockLogger = {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn()
  }
  const loggerFunc: any = vi.fn(() => mockLogger)
  loggerFunc.setLevel = vi.fn()
  return {
    default: loggerFunc
  }
})

vi.mock('../src/otel-push.js', async (importOriginal) => ({
  ...(await importOriginal<typeof OtelPush>()),
  pushRunManifests: vi.fn()
}))

describe('DevToolsAppLauncher', () => {
  const mockServer = { address: () => ({ port: 3000 }) }
  const mockBrowser = {
    url: vi.fn().mockResolvedValue(undefined),
    getTitle: vi.fn().mockResolvedValue('Test'),
    deleteSession: vi.fn().mockResolvedValue(undefined)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.DEVTOOLS_APP_REUSE
    delete process.env.DEVTOOLS_APP_PORT
    delete process.env.DEVTOOLS_APP_HOST
    delete process.env.DEVTOOLS_DASHBOARD_HOST
    delete process.env.DEVTOOLS_DASHBOARD_PORT
    delete process.env.DEVTOOLS_PARALLEL
    mockBrowser.url.mockResolvedValue(undefined)
    mockBrowser.getTitle.mockResolvedValue('Test')
    mockBrowser.deleteSession.mockResolvedValue(undefined)
  })

  describe('onPrepare', () => {
    it('starts the backend with the dashboard tools on and prints how to connect an AI, past the logger', async () => {
      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3002
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)
      const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true)

      const launcher = new DevToolsAppLauncher({ port: 3000, mcp: true })
      await launcher.onPrepare(
        undefined as never,
        [{ browserName: 'chrome' }] as any
      )

      expect(backend.start).toHaveBeenCalledWith(
        expect.objectContaining({ mcp: true })
      )
      const printed = written.mock.calls.map(([text]) => String(text)).join('')
      written.mockRestore()
      expect(printed).toContain(
        'claude mcp add wdio-devtools -- npx -y -p @wdio/devtools-backend devtools-mcp'
      )
      expect(printed).toContain('http://localhost:3002/mcp')
    })

    it('should start devtools backend and update capabilities', async () => {
      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)

      expect(backend.start).toHaveBeenCalledWith({
        port: 3000,
        hostname: undefined,
        mcp: undefined
      })
      expect(caps[0]['wdio:devtoolsOptions']).toEqual({
        port: 3000,
        hostname: 'localhost'
      })
      expect(remote).toHaveBeenCalled()
      expect(mockBrowser.url).toHaveBeenCalledWith('http://localhost:3000')
      // Inherited by every worker, a watch-mode rerun's included.
      expect(process.env.DEVTOOLS_DASHBOARD_HOST).toBe('localhost')
      expect(process.env.DEVTOOLS_DASHBOARD_PORT).toBe('3000')
    })

    it('skips the backend and the window in telemetry mode', async () => {
      const launcher = new DevToolsAppLauncher({ mode: 'telemetry' })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)

      expect(backend.start).not.toHaveBeenCalled()
      expect(caps[0]['wdio:devtoolsOptions']).toBeUndefined()
    })

    it('should use custom hostname', async () => {
      const customServer = { address: () => ({ port: 4000 }) }
      vi.mocked(backend.start).mockResolvedValue({
        server: customServer,
        port: 4000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)

      const launcher = new DevToolsAppLauncher({
        hostname: '127.0.0.1',
        port: 4000
      })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)

      expect(caps[0]['wdio:devtoolsOptions']).toEqual({
        port: 4000,
        hostname: '127.0.0.1'
      })
    })

    it('should reuse existing devtools app when DEVTOOLS_APP_REUSE is set', async () => {
      process.env.DEVTOOLS_APP_REUSE = '1'
      process.env.DEVTOOLS_APP_PORT = '5000'
      process.env.DEVTOOLS_APP_HOST = 'localhost'

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)

      // Should not start new server
      expect(backend.start).not.toHaveBeenCalled()

      // Should use existing port
      expect(caps[0]['wdio:devtoolsOptions']).toEqual({
        port: 5000,
        hostname: 'localhost'
      })
      expect(process.env.DEVTOOLS_DASHBOARD_PORT).toBe('5000')
    })

    it('gives each suite of a rerun its own capability', async () => {
      process.env.DEVTOOLS_APP_REUSE = '1'
      process.env.DEVTOOLS_APP_PORT = '5000'
      process.env.DEVTOOLS_RERUN_GROUPS = JSON.stringify({
        groups: [
          { specFile: '/a.ts', options: {} },
          { specFile: '/b.ts', options: {} }
        ]
      })
      const caps = [{ browserName: 'chrome' }] as any
      await new DevToolsAppLauncher({}).onPrepare(undefined as never, caps)
      delete process.env.DEVTOOLS_RERUN_GROUPS

      expect(caps.map((cap: any) => cap['wdio:specs'])).toEqual([
        ['/a.ts'],
        ['/b.ts']
      ])
      expect(caps[1]['wdio:devtoolsOptions'].port).toBe(5000)
    })

    it.each([
      [{ maxInstances: 2 }, {}, '2'],
      [{ maxInstances: 100 }, {}, '3'],
      [{ maxInstances: 2 }, { parallel: 5 }, '5']
    ])(
      'lets the dashboard run %j with %j as %s at once',
      async (config, options, expected) => {
        vi.mocked(backend.start).mockResolvedValue({
          server: mockServer,
          port: 3002
        } as any)
        vi.mocked(remote).mockResolvedValue(mockBrowser as any)
        await new DevToolsAppLauncher(options).onPrepare(
          config as never,
          [{ browserName: 'chrome' }] as any
        )
        expect(process.env.DEVTOOLS_PARALLEL).toBe(expected)
      }
    )

    it('should handle server start failure', async () => {
      vi.mocked(backend.start).mockRejectedValue(new Error('Failed to start'))

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps = [{ browserName: 'chrome' }] as any

      // Should not throw, just log error
      await expect(
        launcher.onPrepare(undefined as never, caps)
      ).resolves.toBeUndefined()
    })

    it('should handle missing port in server address', async () => {
      const mockServer = {
        address: () => null
      }

      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 0
      } as any)

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)

      // Should handle gracefully
      expect(backend.start).toHaveBeenCalled()
    })

    it('should not update non-array capabilities', async () => {
      const mockServer = {
        address: () => ({ port: 3000 })
      }

      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps: any = {
        browserName: 'chrome'
      }

      await launcher.onPrepare(undefined as never, caps)

      // Should not throw or modify non-array caps
      expect(caps['wdio:devtoolsOptions']).toBeUndefined()
    })

    it('should update multiple capabilities', async () => {
      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps = [
        { browserName: 'chrome' },
        { browserName: 'firefox' },
        { browserName: 'edge' }
      ] as any

      await launcher.onPrepare(undefined as never, caps)

      caps.forEach((cap: any) => {
        expect(cap['wdio:devtoolsOptions']).toEqual({
          port: 3000,
          hostname: 'localhost'
        })
      })
    })

    it('should pass devtoolsCapabilities to remote', async () => {
      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)

      const customCaps = {
        browserName: 'chrome',
        'goog:chromeOptions': { args: ['--headless'] }
      }

      const launcher = new DevToolsAppLauncher({
        port: 3000,
        devtoolsCapabilities: customCaps
      })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)

      expect(remote).toHaveBeenCalledWith(
        expect.objectContaining({
          capabilities: expect.objectContaining(customCaps)
        })
      )
    })

    it('opens the dashboard over WebDriver, which needs no `devtools` package', async () => {
      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      await launcher.onPrepare(
        undefined as never,
        [{ browserName: 'chrome' }] as any
      )

      const [params] = vi.mocked(remote).mock.calls[0]
      expect(params).not.toHaveProperty('automationProtocol')
      expect(params.capabilities).toEqual(
        expect.objectContaining({
          'wdio:enforceWebDriverClassic': true,
          'goog:chromeOptions': expect.objectContaining({
            excludeSwitches: ['enable-automation']
          })
        })
      )
    })
  })

  describe('the dashboard window', () => {
    it('lets the tests start before the window has opened, and waits for it at the end', async () => {
      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      let openWindow: (browser: unknown) => void = () => {}
      vi.mocked(remote).mockReturnValue(
        new Promise((resolve) => {
          openWindow = resolve
        }) as any
      )
      mockBrowser.getTitle.mockRejectedValue(new Error('Browser closed'))
      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)
      expect(caps[0]['wdio:devtoolsOptions']).toEqual({
        port: 3000,
        hostname: 'localhost'
      })
      expect(mockBrowser.url).not.toHaveBeenCalled()

      const completing = launcher.onComplete(0, {})
      openWindow(mockBrowser)
      await completing
      expect(mockBrowser.url).toHaveBeenCalledWith('http://localhost:3000')
      expect(mockBrowser.deleteSession).toHaveBeenCalled()
    })
  })

  describe('warm reruns', () => {
    const configFile = '/project/wdio.conf.ts'
    const prepare = async (
      options: Record<string, unknown>,
      config: Record<string, unknown>,
      caps: unknown[]
    ) => {
      process.env.DEVTOOLS_WDIO_CONFIG = configFile
      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)
      await new DevToolsAppLauncher(options as never).onPrepare(
        config as never,
        caps as never
      )
    }
    afterEach(() => {
      delete process.env.DEVTOOLS_WDIO_CONFIG
    })

    it('hands the backend a warm rerun handler for a run of one capability on the local runner', async () => {
      await prepare({}, { runner: 'local' }, [{ browserName: 'chrome' }])

      expect(backend.setWarmRerunHandler).toHaveBeenCalledWith(
        expect.objectContaining({ run: expect.any(Function) })
      )
    })

    it.each([
      ['warmReruns: false', { warmReruns: false }, { runner: 'local' }, 1],
      ['several capabilities', {}, { runner: 'local' }, 2],
      ['another runner', {}, { runner: ['browser', {}] }, 1]
    ])('leaves every rerun cold with %s', async (_, options, config, count) => {
      await prepare(
        options,
        config,
        Array.from({ length: count }, () => ({ browserName: 'chrome' }))
      )

      expect(backend.setWarmRerunHandler).not.toHaveBeenCalled()
    })
  })

  describe('onComplete', () => {
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    it('pushes this run manifests from the output dir in trace mode', async () => {
      vi.stubEnv('DEVTOOLS_RUN_ID', 'run-42')
      const launcher = new DevToolsAppLauncher({
        mode: 'trace',
        otel: { traceZips: true }
      })

      await launcher.onComplete(0, { outputDir: '/out' })

      expect(pushRunManifests).toHaveBeenCalledWith(
        expect.objectContaining({
          dir: '/out/test-results',
          runId: 'run-42',
          options: { traceZips: true }
        })
      )
    })

    it('warns that traceZips has no effect in telemetry mode', async () => {
      const launcher = new DevToolsAppLauncher({
        mode: 'telemetry',
        otel: { traceZips: true }
      })

      await launcher.onComplete(0, {})

      expect(
        logger('@wdio/devtools-service:Launcher').warn
      ).toHaveBeenCalledWith(
        'telemetry mode writes no zips, so otel.traceZips has no effect'
      )
      expect(pushRunManifests).toHaveBeenCalled()
    })

    it('passes the start time recorded in onPrepare to the push', async () => {
      const launcher = new DevToolsAppLauncher({ mode: 'telemetry', otel: {} })
      await launcher.onPrepare(
        undefined as never,
        [{ browserName: 'chrome' }] as any
      )
      await launcher.onComplete(0, {})

      const { startedAtMs } = vi.mocked(pushRunManifests).mock.calls.at(-1)![0]
      expect(startedAtMs).toBeGreaterThan(0)
      expect(startedAtMs).toBeLessThanOrEqual(Date.now())
    })

    it('prints the push outcome to the terminal', async () => {
      const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
      const stderr = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await new DevToolsAppLauncher({ mode: 'trace', otel: {} }).onComplete(
        0,
        {}
      )

      const { log } = vi.mocked(pushRunManifests).mock.calls.at(-1)![0]
      log.info('pushed 2 tests')
      log.warn('push incomplete')

      expect(stdout).toHaveBeenCalledWith('[devtools] pushed 2 tests')
      expect(stderr).toHaveBeenCalledWith('[devtools] push incomplete')
      stdout.mockRestore()
      stderr.mockRestore()
    })

    it('does not push without the otel option', async () => {
      await new DevToolsAppLauncher({ mode: 'trace' }).onComplete(0, {})

      expect(pushRunManifests).not.toHaveBeenCalled()
    })

    it('skips the otel push in live mode with a warning', async () => {
      const launcher = new DevToolsAppLauncher({ otel: {} })

      await launcher.onComplete(0, {})

      expect(
        logger('@wdio/devtools-service:Launcher').warn
      ).toHaveBeenCalledWith(
        'otel is ignored in live mode; use trace or telemetry'
      )
    })

    it('should wait for browser window to close', async () => {
      let getTitleCallCount = 0
      mockBrowser.getTitle.mockImplementation(() => {
        getTitleCallCount++
        return getTitleCallCount <= 1
          ? Promise.resolve('Test')
          : Promise.reject(new Error('Browser closed'))
      })

      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)
      const written = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
      await launcher.onComplete(1, {})
      const printed = written.mock.calls.map(([text]) => String(text)).join('')
      written.mockRestore()

      expect(printed).toContain('Close the dashboard window to finish.')
      expect(printed).toContain('Tests failed, so this run ends with an error')
      expect(mockBrowser.getTitle).toHaveBeenCalled()
      expect(mockBrowser.deleteSession).toHaveBeenCalled()
      vi.useRealTimers()
    }, 10000)

    // Regression: WebdriverIO passes 0 while it still holds a start-up error, so Ctrl-C ended such a run as a pass.
    it.each([
      [0, 0, 1],
      [0, 2, 0],
      [1, 2, 1]
    ])(
      'given exit code %i and %i finished specs, Ctrl-C ends with %i',
      async (exitCode, finished, kept) => {
        vi.mocked(backend.start).mockResolvedValue({ port: 3000 } as any)
        mockBrowser.getTitle.mockRejectedValue(new Error('Browser closed'))
        vi.mocked(remote).mockResolvedValue(mockBrowser as any)
        const keep = vi.spyOn(exitCodes, 'keepExitCodeOnInterrupt')
        const launcher = new DevToolsAppLauncher({ port: 3000 })

        await launcher.onPrepare(undefined as never, [{}] as any)
        await launcher.onComplete(exitCode, {}, [], { finished })

        expect(keep).toHaveBeenCalledWith(kept)
        keep.mockRestore()
      }
    )

    it('should handle no browser instance', async () => {
      const launcher = new DevToolsAppLauncher({ port: 3000 })

      // Should not throw
      await expect(launcher.onComplete(0, {})).resolves.toBeUndefined()
    })

    it('should handle deleteSession errors', async () => {
      mockBrowser.getTitle.mockRejectedValue(new Error('Browser closed'))
      mockBrowser.deleteSession.mockRejectedValue(
        new Error('Session already closed')
      )

      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)

      const launcher = new DevToolsAppLauncher({ port: 3000 })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)
      await expect(launcher.onComplete(0, {})).resolves.toBeUndefined()
    })
  })

  describe('configPathFromArgv', () => {
    let originalArgv: string[]
    beforeEach(() => {
      originalArgv = process.argv
    })
    afterEach?.(() => {
      process.argv = originalArgv
    })

    it('returns undefined when no --config is present', () => {
      process.argv = ['node', 'cli']
      expect(configPathFromArgv()).toBeUndefined()
      process.argv = originalArgv
    })

    it('resolves --config <path> against cwd when relative', () => {
      process.argv = ['node', 'cli', '--config', 'wdio.conf.ts']
      expect(configPathFromArgv()).toBe(
        path.resolve(process.cwd(), 'wdio.conf.ts')
      )
      process.argv = originalArgv
    })

    it('returns absolute --config path verbatim', () => {
      const abs = '/abs/wdio.conf.cjs'
      process.argv = ['node', 'cli', '-c', abs]
      expect(configPathFromArgv()).toBe(abs)
      process.argv = originalArgv
    })

    it('ignores --config when value does not match the conf naming pattern', () => {
      process.argv = ['node', 'cli', '--config', 'not-a-conf.txt']
      expect(configPathFromArgv()).toBeUndefined()
      process.argv = originalArgv
    })

    it('finds a positional .conf.* path when no --config flag', () => {
      process.argv = ['node', 'cli', 'wdio.conf.ts', '--spec', 's']
      expect(configPathFromArgv()).toBe(
        path.resolve(process.cwd(), 'wdio.conf.ts')
      )
      process.argv = originalArgv
    })
  })

  describe('detectInvocationSpecs', () => {
    let originalArgv: string[]
    beforeEach(() => {
      originalArgv = process.argv
    })

    it('returns [] when no --spec is given', () => {
      process.argv = ['node', 'cli']
      expect(detectInvocationSpecs()).toEqual([])
      process.argv = originalArgv
    })

    it('splits comma-separated --spec values and resolves each against cwd', () => {
      process.argv = ['node', 'cli', '--spec', 'a.test.ts,b.test.ts']
      const result = detectInvocationSpecs()
      expect(result).toEqual([
        path.resolve(process.cwd(), 'a.test.ts'),
        path.resolve(process.cwd(), 'b.test.ts')
      ])
      process.argv = originalArgv
    })

    it('honors absolute spec paths verbatim', () => {
      process.argv = ['node', 'cli', '-s', '/abs/a.test.ts']
      expect(detectInvocationSpecs()).toEqual(['/abs/a.test.ts'])
      process.argv = originalArgv
    })

    it('drops empty entries inside comma-separated --spec values', () => {
      process.argv = ['node', 'cli', '--spec', 'a.ts, ,b.ts,']
      const result = detectInvocationSpecs()
      expect(result).toHaveLength(2)
      process.argv = originalArgv
    })
  })

  describe('integration', () => {
    it('should handle full lifecycle', async () => {
      mockBrowser.getTitle.mockRejectedValue(new Error('Browser closed'))

      vi.mocked(backend.start).mockResolvedValue({
        server: mockServer,
        port: 3000
      } as any)
      vi.mocked(remote).mockResolvedValue(mockBrowser as any)

      const launcher = new DevToolsAppLauncher({
        port: 3000,
        hostname: 'localhost'
      })
      const caps = [{ browserName: 'chrome' }] as any

      await launcher.onPrepare(undefined as never, caps)

      expect(backend.start).toHaveBeenCalled()
      expect(remote).toHaveBeenCalled()
      expect(mockBrowser.url).toHaveBeenCalledWith('http://localhost:3000')
      expect(caps[0]['wdio:devtoolsOptions']).toBeDefined()

      await launcher.onComplete(0, {})
      expect(mockBrowser.deleteSession).toHaveBeenCalled()
    })
  })
})
