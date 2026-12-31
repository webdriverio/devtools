import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import kill from 'tree-kill'
import {
  RUNNER_ENV,
  RERUN_SLOT,
  REUSE_ENV,
  type RunnerRequestBody
} from '@wdio/devtools-shared'

import type * as BinResolver from '../src/bin-resolver.js'

vi.mock('node:child_process')
vi.mock('tree-kill')
vi.mock('node:fs', () => ({
  default: {
    existsSync: vi.fn().mockReturnValue(true),
    readFileSync: vi.fn()
  }
}))

vi.mock('../src/bin-resolver.js', async (importOriginal) => {
  const actual = await importOriginal<typeof BinResolver>()
  return {
    ...actual,
    resolveNightwatchBin: vi.fn(actual.resolveNightwatchBin)
  }
})

vi.mock('node:module', () => ({
  createRequire: () => ({
    resolve: () => '/mock/wdio/cli/index.js'
  })
}))

// What resolveWdioBin derives from the resolve mock above. It is checked with
// existsSync at SPAWN time, so any test that narrows the existsSync mock to its
// own config path has to allow this too.
const MOCK_WDIO_BIN = '/mock/wdio/bin/wdio.js'

// Now import after mocks are set up
const { testRunner } = await import('../src/runner.js')
const { resolveNightwatchBin } = await import('../src/bin-resolver.js')

describe('TestRunner', () => {
  const mockConfigPath = '/test/wdio.conf.ts'
  const mockSpecFile = '/test/specs/test.spec.ts'
  const mockChild = {
    once: vi.fn((event: string, callback: (err?: Error) => void) => {
      if (event === 'spawn') {
        setTimeout(() => callback(), 0)
      }
    }),
    pid: 12345
  } as any

  const createMockChild = (spawnCallback = true, errorCallback = false) =>
    ({
      once: vi.fn((event, callback) => {
        if (event === 'spawn' && spawnCallback) {
          callback()
        }
        if (event === 'error' && errorCallback) {
          callback(new Error('Spawn failed'))
        }
      }),
      pid: 12345
    }) as any

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(fs.existsSync).mockReturnValue(true)
    process.env.DEVTOOLS_RUNNER_CWD = ''
    process.env.DEVTOOLS_WDIO_CONFIG = ''
    process.env.DEVTOOLS_WDIO_BIN = ''
  })

  afterEach(() => {
    testRunner.stop()
  })

  describe('framework filters', () => {
    beforeEach(() => {
      vi.mocked(spawn).mockReturnValue(mockChild)
    })

    it('should apply correct filters for cucumber, mocha, and jasmine frameworks', async () => {
      const frameworks = [
        { name: 'cucumber', flag: '--cucumberOpts.name' },
        { name: 'mocha', flag: '--mochaOpts.grep' },
        { name: 'jasmine', flag: '--jasmineOpts.grep' }
      ]

      for (let i = 0; i < frameworks.length; i++) {
        const { name, flag } = frameworks[i]
        await testRunner.run({
          uid: `test-${i + 1}`,
          entryType: 'test',
          framework: name as any,
          fullTitle: `${name} test`,
          specFile: mockSpecFile,
          configFile: mockConfigPath
        })
        expect(vi.mocked(spawn).mock.calls[i][1]).toEqual(
          expect.arrayContaining([flag])
        )
        testRunner.stop()
      }
    })
  })

  describe('run and stop', () => {
    it('should stop existing run and restart with environment variables', async () => {
      vi.mocked(spawn).mockReturnValue(mockChild)
      const payload: RunnerRequestBody = {
        uid: 'test-1',
        entryType: 'test',
        configFile: mockConfigPath,
        devtoolsHost: 'localhost',
        devtoolsPort: 3000
      }

      const firstRun = testRunner.run(payload)
      await new Promise((resolve) => setTimeout(resolve, 10))

      // A concurrent run stops the existing process and starts a new one
      await expect(testRunner.run(payload)).resolves.toBeUndefined()

      const env = vi.mocked(spawn).mock.calls[0][2]?.env as Record<
        string,
        string
      >
      expect(env.DEVTOOLS_APP_HOST).toBe('localhost')
      expect(env.DEVTOOLS_APP_PORT).toBe('3000')
      expect(env.DEVTOOLS_APP_REUSE).toBe('1')

      testRunner.stop()
      await firstRun.catch(() => {})
    })

    it('hands the run-everything command down to the child', async () => {
      // See REUSE_ENV.LAUNCH_COMMAND in shared for why the child cannot work
      // this out for itself.
      vi.mocked(spawn).mockReturnValue(mockChild)
      const payload: RunnerRequestBody = {
        uid: 'tests/test_a.py::test_two',
        entryType: 'test',
        devtoolsHost: 'localhost',
        devtoolsPort: 3000,
        launchCommand: 'python -m pytest',
        rerunCommand: `python -m pytest ${RERUN_SLOT.testId}`
      }

      const run = testRunner.run(payload)
      await new Promise((resolve) => setTimeout(resolve, 10))

      const env = vi.mocked(spawn).mock.calls[0][2]?.env as Record<
        string,
        string
      >
      expect(env[REUSE_ENV.LAUNCH_COMMAND]).toBe('python -m pytest')

      testRunner.stop()
      await run.catch(() => {})
    })

    it('names the preserved test a replayed rerun serves, and nothing for a plain rerun', async () => {
      vi.mocked(spawn).mockReturnValue(mockChild)
      process.env[REUSE_ENV.REPLAY_FROM] = 'inherited-from-an-earlier-run'
      const payload: RunnerRequestBody = {
        uid: 'tests/test_a.py::test_two',
        entryType: 'test',
        devtoolsHost: 'localhost',
        devtoolsPort: 3000,
        rerunCommand: `python -m pytest ${RERUN_SLOT.testId}`
      }
      try {
        for (const [replayFrom, expected] of [
          ['tests/test_a.py::test_two', 'tests/test_a.py::test_two'],
          [undefined, undefined]
        ] as const) {
          vi.mocked(spawn).mockClear()
          const run = testRunner.run({ ...payload, replayFrom })
          await new Promise((resolve) => setTimeout(resolve, 10))
          const env = vi.mocked(spawn).mock.calls[0][2]?.env as Record<
            string,
            string
          >
          expect(env[REUSE_ENV.REPLAY_FROM]).toBe(expected)
          testRunner.stop()
          await run.catch(() => {})
        }
      } finally {
        delete process.env[REUSE_ENV.REPLAY_FROM]
      }
    })

    it('should handle spawn errors', async () => {
      const errorChild = createMockChild(false, true)
      vi.mocked(spawn).mockReturnValue(errorChild)

      await expect(
        testRunner.run({
          uid: 'test-1',
          entryType: 'test',
          configFile: mockConfigPath
        })
      ).rejects.toThrow('Spawn failed')
    })
  })

  describe('early exit', () => {
    const rerun: RunnerRequestBody = {
      uid: 'test-1',
      entryType: 'test',
      configFile: mockConfigPath,
      devtoolsHost: 'localhost',
      devtoolsPort: 3000
    }
    const spawnedChildren: EventEmitter[] = []

    beforeEach(() => {
      spawnedChildren.length = 0
      vi.mocked(spawn).mockImplementation(() => {
        const child = Object.assign(new EventEmitter(), { pid: 12345 })
        spawnedChildren.push(child)
        setTimeout(() => child.emit('spawn'), 0)
        return child as any
      })
    })

    it('reports a run that exits before its worker connects', async () => {
      const onEarlyExit = vi.fn()
      testRunner.onEarlyExit(onEarlyExit)
      await testRunner.run(rerun)

      spawnedChildren[0].emit('close', 1, null)

      expect(onEarlyExit).toHaveBeenCalledWith(
        'Run exited before reporting (exit code 1)'
      )
      // An unconsumed flag would make the next unrelated worker read as a rerun child.
      expect(testRunner.consumeRerunChildFlag()).toBe(false)
    })

    it('names the signal that ended it', async () => {
      const onEarlyExit = vi.fn()
      testRunner.onEarlyExit(onEarlyExit)
      await testRunner.run(rerun)

      spawnedChildren[0].emit('close', null, 'SIGKILL')

      expect(onEarlyExit).toHaveBeenCalledWith(
        'Run exited before reporting (signal SIGKILL)'
      )
    })

    it('stays silent for a run whose worker connected', async () => {
      const onEarlyExit = vi.fn()
      testRunner.onEarlyExit(onEarlyExit)
      await testRunner.run(rerun)
      testRunner.consumeRerunChildFlag()

      spawnedChildren[0].emit('close', 0, null)

      expect(onEarlyExit).not.toHaveBeenCalled()
    })

    it('ignores a stopped child closing after its replacement started', async () => {
      const onEarlyExit = vi.fn()
      testRunner.onEarlyExit(onEarlyExit)
      await testRunner.run(rerun)
      testRunner.stop()
      await testRunner.run(rerun)

      spawnedChildren[0].emit('close', null, 'SIGTERM')
      expect(onEarlyExit).not.toHaveBeenCalled()

      // The replacement still owns the slot, so its own early exit is reported.
      spawnedChildren[1].emit('close', 1, null)
      expect(onEarlyExit).toHaveBeenCalledTimes(1)
    })
  })

  describe('configuration', () => {
    it('should find config and use environment variables', async () => {
      const specFile = '/project/test/specs/test.spec.ts'
      const configInTestDir = '/project/test/wdio.conf.ts'
      const envConfig = '/custom/wdio.conf.ts'

      const mockChild = {
        once: vi.fn((event, callback) => {
          if (event === 'spawn') {
            callback()
          }
        }),
        pid: 12345
      } as any

      vi.mocked(spawn).mockReturnValue(mockChild)

      // Test with spec file location
      vi.mocked(fs.existsSync).mockImplementation(
        (path) => path === configInTestDir || path === MOCK_WDIO_BIN
      )
      await testRunner.run({ uid: 'test-1', entryType: 'test', specFile })
      expect(vi.mocked(spawn).mock.calls[0][1]).toContain(configInTestDir)
      testRunner.stop()

      // Test with env variable
      process.env.DEVTOOLS_WDIO_CONFIG = envConfig
      vi.mocked(fs.existsSync).mockImplementation(
        (path) => path === envConfig || path === MOCK_WDIO_BIN
      )
      await testRunner.run({ uid: 'test-2', entryType: 'test' })
      expect(vi.mocked(spawn).mock.calls[1][1]).toContain(envConfig)
      testRunner.stop()
    })

    it('should throw error if config cannot be found', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)

      const payload: RunnerRequestBody = {
        uid: 'test-1',
        entryType: 'test'
      }

      const mockChild = {
        once: vi.fn(),
        pid: 12345
      } as any

      vi.mocked(spawn).mockReturnValue(mockChild)

      await expect(testRunner.run(payload)).rejects.toThrow(
        'Cannot locate WDIO config'
      )
    })
  })

  describe('spec file normalization', () => {
    it('should handle file:// URLs', async () => {
      const payload: RunnerRequestBody = {
        uid: 'test-1',
        entryType: 'test',
        specFile: 'file:///project/test.spec.ts',
        configFile: mockConfigPath
      }

      vi.mocked(spawn).mockReturnValue(createMockChild())
      await testRunner.run(payload)

      const args = vi.mocked(spawn).mock.calls[0][1] as string[]
      expect(args.some((arg) => arg.includes('/project/test.spec.ts'))).toBe(
        true
      )
    })

    it('should extract spec from callSource', async () => {
      vi.mocked(spawn).mockReturnValue(createMockChild())
      await testRunner.run({
        uid: 'test-1',
        entryType: 'test',
        callSource: '/project/test.spec.ts:10:5',
        configFile: mockConfigPath
      })
      expect(spawn).toHaveBeenCalled()
    })

    it('should resolve relative paths', async () => {
      vi.mocked(spawn).mockReturnValue(createMockChild())
      await testRunner.run({
        uid: 'test-1',
        entryType: 'test',
        specFile: 'test/test.spec.ts',
        configFile: mockConfigPath
      })

      const args = vi.mocked(spawn).mock.calls[0][1] as string[]
      expect(
        args.some((arg) => arg.startsWith('/') || path.isAbsolute(arg))
      ).toBe(true)
    })
  })

  describe('line number resolution', () => {
    it('should use lineNumber from payload', async () => {
      vi.mocked(spawn).mockReturnValue(createMockChild())
      await testRunner.run({
        uid: 'test-1',
        entryType: 'test',
        specFile: mockSpecFile,
        lineNumber: 42,
        configFile: mockConfigPath
      })

      const args = vi.mocked(spawn).mock.calls[0][1] as string[]
      expect(args.some((arg) => arg.includes(':42'))).toBe(true)
    })

    it('should extract line number from callSource', async () => {
      vi.mocked(spawn).mockReturnValue(createMockChild())
      await testRunner.run({
        uid: 'test-1',
        entryType: 'test',
        specFile: mockSpecFile,
        callSource: '/project/test.spec.ts:25:10',
        configFile: mockConfigPath
      })

      const args = vi.mocked(spawn).mock.calls[0][1] as string[]
      expect(args.some((arg) => arg.includes(':25'))).toBe(true)
    })
  })

  describe('runAll mode', () => {
    it('should not use spec filter when runAll is true', async () => {
      delete process.env.DEVTOOLS_WDIO_INITIAL_SPECS
      vi.mocked(spawn).mockReturnValue(createMockChild())
      await testRunner.run({
        uid: 'run-all',
        entryType: 'suite',
        runAll: true,
        configFile: mockConfigPath
      })

      const args = vi.mocked(spawn).mock.calls[0][1] as string[]
      expect(args).not.toContain('--spec')
    })

    it('scopes runAll to DEVTOOLS_WDIO_INITIAL_SPECS when set', async () => {
      const initial = ['/abs/a.feature', '/abs/b.feature'].join(path.delimiter)
      process.env.DEVTOOLS_WDIO_INITIAL_SPECS = initial
      vi.mocked(spawn).mockReturnValue(createMockChild())

      await testRunner.run({
        uid: 'run-all',
        entryType: 'suite',
        runAll: true,
        configFile: mockConfigPath
      })

      const args = vi.mocked(spawn).mock.calls[0][1] as string[]
      // Each detected spec should appear as its own --spec entry.
      const specPositions = args
        .map((a, i) => (a === '--spec' ? i : -1))
        .filter((i) => i >= 0)
      expect(specPositions).toHaveLength(2)
      const specValues = specPositions.map((i) => args[i + 1])
      expect(specValues).toEqual(['/abs/a.feature', '/abs/b.feature'])

      delete process.env.DEVTOOLS_WDIO_INITIAL_SPECS
    })

    // Regression: Nightwatch's Run all ran every spec in the config, not the selection the run was launched with.
    it('replays the selection a Nightwatch run was launched with', async () => {
      process.env.DEVTOOLS_NIGHTWATCH_BIN = '/mock/nightwatch/bin/nightwatch'
      process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS = JSON.stringify([
        '/abs/tests/login.js',
        '--tag',
        'smoke'
      ])
      vi.mocked(spawn).mockReturnValue(createMockChild())
      try {
        await testRunner.run({
          uid: 'run-all',
          entryType: 'suite',
          runAll: true,
          framework: 'nightwatch',
          configFile: mockConfigPath
        })
        const args = vi.mocked(spawn).mock.calls[0][1] as string[]
        expect(args.slice(-3)).toEqual([
          '/abs/tests/login.js',
          '--tag',
          'smoke'
        ])
        expect(args).not.toContain('--spec')
      } finally {
        delete process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS
        delete process.env.DEVTOOLS_NIGHTWATCH_BIN
      }
    })

    // Regression: resolving the binary from the launch directory missed a Nightwatch installed beside a nested config.
    it('spawns from the launch directory but finds Nightwatch beside its config', async () => {
      process.env.DEVTOOLS_NIGHTWATCH_BIN = '/mock/nightwatch/bin/nightwatch'
      process.env.DEVTOOLS_RUNNER_CWD = '/launch/dir'
      vi.mocked(spawn).mockReturnValue(createMockChild())
      try {
        await testRunner.run({
          uid: 'run-all',
          entryType: 'suite',
          runAll: true,
          framework: 'nightwatch',
          configFile: mockConfigPath
        })
        expect(vi.mocked(resolveNightwatchBin)).toHaveBeenLastCalledWith(
          path.dirname(mockConfigPath),
          '/launch/dir'
        )
        expect(vi.mocked(spawn).mock.calls[0][2]?.cwd).toBe('/launch/dir')
      } finally {
        delete process.env.DEVTOOLS_RUNNER_CWD
        delete process.env.DEVTOOLS_NIGHTWATCH_BIN
      }
    })

    it('runs the whole Nightwatch config when the selection is absent or unreadable', async () => {
      vi.mocked(spawn).mockReturnValue(createMockChild())
      process.env.DEVTOOLS_NIGHTWATCH_BIN = '/mock/nightwatch/bin/nightwatch'
      process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS = '{not json'
      try {
        await testRunner.run({
          uid: 'run-all',
          entryType: 'suite',
          runAll: true,
          framework: 'nightwatch',
          configFile: mockConfigPath
        })
        const args = vi.mocked(spawn).mock.calls[0][1] as string[]
        expect(args.slice(-2)).toEqual(['--config', mockConfigPath])
      } finally {
        delete process.env.DEVTOOLS_NIGHTWATCH_INITIAL_ARGS
        delete process.env.DEVTOOLS_NIGHTWATCH_BIN
      }
    })
  })

  describe('framework dispatch via Map (CodeQL hardening)', () => {
    beforeEach(() => {
      vi.mocked(spawn).mockReturnValue(createMockChild())
    })

    // Unknown framework names — including prototype keys — must not reach a
    // builder. They fall through to DEFAULT_FILTERS which only emits --spec.
    it.each(['unknown', '__proto__', 'constructor', 'hasOwnProperty'])(
      'falls back to DEFAULT_FILTERS for framework %s',
      async (framework) => {
        await testRunner.run({
          uid: `t-${framework}`,
          entryType: 'test',
          framework: framework as any,
          specFile: mockSpecFile,
          configFile: mockConfigPath
        })
        const args = vi.mocked(spawn).mock.calls.at(-1)![1] as string[]
        expect(args).toContain('--spec')
        expect(args).not.toContain('--mochaOpts.grep')
        expect(args).not.toContain('--jasmineOpts.grep')
        expect(args).not.toContain('--cucumberOpts.name')
        testRunner.stop()
      }
    )
  })

  // A pytest nodeid is matched LITERALLY, so the escaping the name-pattern
  // runners need would turn it into an id no test has. Measured: `pytest
  // 'test_thing\.py::test_a'` collects nothing and exits 0, so a broken slot
  // reads as a rerun that ran and passed.
  describe('exact-id rerun templates', () => {
    const pythonRerun = `python3 -m pytest ${'{{testId}}'}`
    const spawnedArgs = () => vi.mocked(spawn).mock.calls.at(-1)![1] as string[]

    beforeEach(() => {
      vi.mocked(spawn).mockReturnValue(createMockChild())
    })

    it('substitutes the uid verbatim, never regex-escaped', async () => {
      await testRunner.run({
        uid: 'examples/test_login.py::TestLogin::test_valid',
        entryType: 'test',
        label: 'test_valid',
        rerunCommand: pythonRerun
      })

      expect(spawnedArgs()).toEqual([
        '-m',
        'pytest',
        'examples/test_login.py::TestLogin::test_valid'
      ])
    })

    it('keeps a parametrized id with spaces as a single argument', async () => {
      await testRunner.run({
        uid: 'test_login.py::test_x[a b]',
        entryType: 'test',
        label: 'test_x[a b]',
        rerunCommand: pythonRerun
      })

      expect(spawnedArgs()).toContain('test_login.py::test_x[a b]')
    })

    it('selects a suite by its id too — a nodeid addresses a file', async () => {
      await testRunner.run({
        uid: 'examples/test_login.py',
        entryType: 'suite',
        label: 'test_login.py',
        rerunCommand: pythonRerun
      })

      expect(spawnedArgs()).toContain('examples/test_login.py')
    })

    it('prefers the uid over the label, which is only a display name', async () => {
      await testRunner.run({
        uid: 'examples/test_login.py::test_valid',
        entryType: 'test',
        label: 'logs in with valid credentials',
        rerunCommand: pythonRerun
      })

      expect(spawnedArgs()).not.toContain('logs in with valid credentials')
    })

    it('targets on the uid alone, with no display name to fall back on', async () => {
      await testRunner.run({
        uid: 'examples/test_login.py::test_valid',
        entryType: 'test',
        rerunCommand: pythonRerun,
        launchCommand: 'python3 -m pytest examples/'
      })

      expect(spawnedArgs()).toContain('examples/test_login.py::test_valid')
    })

    it('falls back to the launch command for a run-all', async () => {
      await testRunner.run({
        uid: '__RUN_ALL__',
        entryType: 'suite',
        runAll: true,
        rerunCommand: pythonRerun,
        launchCommand: 'python3 -m pytest examples/'
      })

      expect(spawnedArgs()).toEqual(['-m', 'pytest', 'examples/'])
    })

    // The Selenium adapter quotes its argv fallback this way; each argument must survive the backend's shell parse whole.
    it('keeps quoted arguments of a run-all launch command whole', async () => {
      await testRunner.run({
        uid: '__RUN_ALL__',
        entryType: 'suite',
        runAll: true,
        launchCommand: "node /x/mocha 'specs/my login.js' --grep 'a b'"
      })

      expect(spawnedArgs()).toEqual([
        '/x/mocha',
        'specs/my login.js',
        '--grep',
        'a b'
      ])
    })

    it('still regex-escapes a name-pattern template', async () => {
      await testRunner.run({
        uid: 'some-uid',
        entryType: 'test',
        label: 'Login (failing)',
        rerunCommand: `npx mocha --grep "${'{{testName}}'}"`
      })

      expect(spawnedArgs()).toContain('--grep')
      expect(spawnedArgs()).toContain('Login \\(failing\\)')
    })
  })

  it('names a single test by its whole title, and a scenario by its own', async () => {
    const named = async (extra: Partial<RunnerRequestBody>) => {
      await testRunner.run({
        uid: 'a',
        entryType: 'test',
        label: 'opens',
        fullTitle: 'Login opens',
        rerunCommand: 'npx mocha --grep "{{testName}}"',
        ...extra
      })
      return (vi.mocked(spawn).mock.calls.at(-1)![1] as string[]).at(-1)
    }
    expect(await named({})).toBe('Login opens')
    expect(await named({ entryType: 'suite', label: 'Login' })).toBe('Login')
  })

  describe('warm reruns', () => {
    const payload: RunnerRequestBody = {
      uid: 'test-1',
      entryType: 'test',
      framework: 'mocha',
      fullTitle: 'Login.signs in',
      specFile: mockSpecFile,
      configFile: mockConfigPath,
      devtoolsHost: 'localhost',
      devtoolsPort: 3000
    }
    const handler = (started: boolean | Error) => ({
      run: vi.fn(() =>
        started instanceof Error
          ? Promise.reject(started)
          : Promise.resolve(started)
      ),
      stop: vi.fn()
    })

    beforeEach(() => {
      vi.mocked(spawn).mockReturnValue(mockChild)
    })
    afterEach(() => {
      testRunner.setWarmRerunHandler(undefined)
    })

    it('hands a mocha rerun to the warm handler, with its filter as options, and spawns nothing', async () => {
      const warm = handler(true)
      testRunner.setWarmRerunHandler(warm)

      await testRunner.run(payload)

      expect(warm.run).toHaveBeenCalledWith(
        {
          specFile: mockSpecFile,
          args: { mochaOpts: { grep: 'Login[.\\s]signs in' } },
          env: expect.objectContaining({ [REUSE_ENV.PORT]: '3000' })
        },
        expect.any(Function),
        expect.any(Function)
      )
      expect(spawn).not.toHaveBeenCalled()
    })

    it.each([
      ['declines', false],
      ['fails to start', new Error('no runner')]
    ])('spawns the rerun when the handler %s', async (_, started) => {
      testRunner.setWarmRerunHandler(handler(started))

      await testRunner.run(payload)

      expect(spawn).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['Run all', { runAll: true }],
      ['a cucumber scenario', { framework: 'cucumber' }],
      ['a rerun with its own command', { rerunCommand: 'npx mocha' }]
    ])('never asks the handler for %s', async (_, overrides) => {
      const warm = handler(true)
      testRunner.setWarmRerunHandler(warm)

      await testRunner.run({ ...payload, ...overrides } as RunnerRequestBody)

      expect(warm.run).not.toHaveBeenCalled()
      expect(spawn).toHaveBeenCalledTimes(1)
    })

    it('reports a warm rerun that ended before its session started as an early exit', async () => {
      const warm = handler(true)
      const exits: string[] = []
      testRunner.onEarlyExit((reason) => exits.push(reason))
      testRunner.setWarmRerunHandler(warm)

      await testRunner.run(payload)
      const [, onEarlyExit] = warm.run.mock.calls[0] as unknown as [
        unknown,
        (reason: string) => void
      ]
      onEarlyExit('Rerun exited before its browser session started')

      expect(exits).toEqual(['Rerun exited before its browser session started'])
    })

    it('stops a warm rerun with Stop, and before the next rerun starts', async () => {
      const warm = handler(true)
      testRunner.setWarmRerunHandler(warm)

      await testRunner.run(payload)
      testRunner.stop()

      expect(warm.stop).toHaveBeenCalledTimes(2)
    })
  })

  describe('a rerun that waits for the one before it', () => {
    const payload = {
      uid: 'a',
      entryType: 'test',
      rerunCommand: 'npx mocha -g "{{testName}}"',
      label: 'a'
    } as RunnerRequestBody
    const child = () => {
      const running = Object.assign(new EventEmitter(), { pid: 1 })
      vi.mocked(spawn).mockImplementationOnce(() => {
        queueMicrotask(() => running.emit('spawn'))
        return running as never
      })
      return running
    }
    const answered = async (waiting: Promise<boolean>) =>
      Promise.race([
        waiting,
        new Promise((resolve) => setTimeout(() => resolve('waiting'), 5))
      ])

    it('is let through once the process has gone, or when there is none', async () => {
      expect(await testRunner.rerunEnded()).toBe(true)
      const running = child()
      await testRunner.run(payload)
      const waiting = testRunner.rerunEnded()
      expect(await answered(waiting)).toBe('waiting')
      running.emit('close', 1, null)
      expect(await waiting).toBe(true)
      expect(await testRunner.rerunEnded()).toBe(true)
    })

    it('is dropped by a stop, and by another run', async () => {
      child()
      await testRunner.run(payload)
      const stopped = testRunner.rerunEnded()
      testRunner.stop()
      expect(await stopped).toBe(false)

      child()
      await testRunner.run(payload)
      const overtaken = testRunner.rerunEnded()
      child()
      await testRunner.run({ ...payload, uid: 'b' })
      expect(await overtaken).toBe(false)
    })

    it('lets only one of those that wait go next', async () => {
      const running = child()
      await testRunner.run(payload)
      const waiting = [testRunner.rerunEnded(), testRunner.rerunEnded()]
      running.emit('close', 0, null)
      expect(await Promise.all(waiting)).toEqual([true, false])
    })

    // Regression: each worker of a parallel rerun read as a run of its own, and the first one's data was dropped.
    it('hands the run its id, which every worker of a rerun reports', async () => {
      testRunner.runId = 'run-1'
      child()
      await testRunner.run(payload)
      const env = vi.mocked(spawn).mock.calls.at(-1)![2].env!
      expect(env[RUNNER_ENV.RUN_ID]).toBe('run-1')
      testRunner.runId = undefined
    })

    // Regression: the one that waited took its place at once, and nobody was told.
    it('lets a run that ran no test be told before the next one starts', async () => {
      const told = vi.fn()
      testRunner.onEarlyExit(told)
      const running = child()
      await testRunner.run(payload)
      const waiting = testRunner.rerunEnded()
      running.emit('close', 1, null)
      expect(await waiting).toBe(true)
      expect(told).toHaveBeenCalledTimes(1)
      testRunner.onEarlyExit(() => {})
    })

    // Regression: a rerun that could not be started was waited for without end.
    it('does not wait for a rerun that failed to start', async () => {
      vi.mocked(spawn).mockImplementationOnce(() => {
        throw new Error('no such command')
      })
      await expect(testRunner.run(payload)).rejects.toThrow('no such command')
      expect(await answered(testRunner.rerunEnded())).toBe(true)
    })

    it('waits for a warm rerun too', async () => {
      const run = vi.fn((..._args: unknown[]) => Promise.resolve(true))
      testRunner.setWarmRerunHandler({ run, stop: vi.fn() })
      await testRunner.run({
        uid: 'a',
        entryType: 'test',
        framework: 'mocha',
        fullTitle: 'a',
        specFile: mockSpecFile,
        configFile: mockConfigPath
      })
      const waiting = testRunner.rerunEnded()
      expect(await answered(waiting)).toBe('waiting')
      ;(run.mock.calls[0]![2] as (exit: string) => void)('exit code 0')
      expect(await waiting).toBe(true)
      testRunner.setWarmRerunHandler(undefined)
    })
  })

  describe('a run of several suites', () => {
    const children: any[] = []
    const entry = (uid: string, file: string, extra = {}) => ({
      uid,
      entryType: 'test' as const,
      fullTitle: uid,
      label: uid,
      specFile: `/test/specs/${file}`,
      ...extra
    })
    const run = (groups: RunnerRequestBody[][], parallel?: number) =>
      testRunner.run({
        ...groups[0][0],
        groups,
        parallel,
        devtoolsHost: 'localhost',
        devtoolsPort: 3000
      })
    const spawned = () =>
      vi
        .mocked(spawn)
        .mock.calls.map(([, args]) => (args as string[]).join(' '))
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    beforeEach(() => {
      children.length = 0
      vi.mocked(resolveNightwatchBin).mockReturnValue('nightwatch.js')
      vi.mocked(spawn).mockImplementation((() => {
        const child: any = Object.assign(new EventEmitter(), {
          pid: 1000 + children.length
        })
        children.push(child)
        queueMicrotask(() => child.emit('spawn'))
        return child
      }) as any)
    })

    it('hands WebdriverIO each suite in one launch, up to the limit at once', async () => {
      const mocha = { framework: 'mocha', configFile: mockConfigPath }
      await run(
        [
          [entry('A.a', 'a.ts', mocha), entry('A.b', 'a.ts', mocha)],
          [entry('B.c', 'b.ts', mocha)]
        ],
        2
      )

      expect(spawn).toHaveBeenCalledTimes(1)
      const [, args, options] = vi.mocked(spawn).mock.calls[0]
      expect(args).toEqual([
        MOCK_WDIO_BIN,
        'run',
        mockConfigPath,
        '--maxInstances',
        '2'
      ])
      expect(JSON.parse(options.env![REUSE_ENV.GROUPS]!).groups).toEqual([
        {
          specFile: '/test/specs/a.ts',
          options: {
            mochaOpts: { grep: '^\\s*A[.\\s]a$|^\\s*A[.\\s]b$' }
          }
        },
        {
          specFile: '/test/specs/b.ts',
          options: { mochaOpts: { grep: '^\\s*B[.\\s]c$' } }
        }
      ])
    })

    it('runs a Nightwatch test a process: a suite in order, no more suites at once than asked', async () => {
      const nightwatch = { framework: 'nightwatch', configFile: '/n.conf.js' }
      await run(
        [
          [entry('a', 'a.js', nightwatch), entry('b', 'a.js', nightwatch)],
          [entry('c', 'c.js', nightwatch)],
          [entry('d', 'd.js', nightwatch)]
        ],
        2
      )
      const testcases = () =>
        spawned().map((args) => args.split('--testcase ')[1].split(' ')[0])

      expect(testcases()).toEqual(['a', 'c'])
      children[1].emit('close', 1, null)
      await settle()
      expect(testcases()).toEqual(['a', 'c', 'd'])
      children[0].emit('close', 1, null)
      await settle()
      expect(testcases()).toEqual(['a', 'c', 'd', 'b'])
    })

    it("has each Nightwatch process pick its own driver port, and one alone keep the config's", async () => {
      const nightwatch = { framework: 'nightwatch', configFile: '/n.conf.js' }
      const cucumber = { ...nightwatch, framework: 'nightwatch-cucumber' }
      await run([
        [entry('a', 'a.js', nightwatch)],
        [entry('b', 'b.feature', cucumber)]
      ])
      children.forEach((child) => child.emit('close', 0, null))
      await settle()
      await testRunner.run(entry('a', 'a.js', nightwatch))

      expect(spawned().map((args) => args.match(/--workers.*/)?.[0])).toEqual([
        '--workers=2 --test-worker',
        '--workers=2',
        undefined
      ])
    })

    // Regression: a test's own title alone also ran the one of that name in every other suite.
    it('has each Selenium process run its own tests only, by their whole titles', async () => {
      const mocha = {
        rerunCommand: 'npx mocha a.js b.js --grep "{{testName}}"'
      }
      const cucumber = {
        rerunCommand: 'npx cucumber-js --name "{{testName}}"'
      }
      const scenario = { entryType: 'suite', label: 'logs in', ...cucumber }
      await run([
        [
          entry('a', 'a.js', {
            ...mocha,
            label: 'opens',
            fullTitle: 'A opens'
          })
        ],
        [entry('b', 'b.js', { ...mocha, entryType: 'suite', label: 'B' })],
        [entry('c', 'c.feature', scenario as Partial<RunnerRequestBody>)]
      ])
      const patterns = vi
        .mocked(spawn)
        .mock.calls.map(([, args]) => new RegExp((args as string[]).at(-1)!))

      expect(patterns.map((p) => p.source)).toEqual([
        '^\\s*A opens$',
        '(?:^|\\s)B(?:\\s|$)',
        '^logs in$'
      ])
      expect(patterns[0].test('B opens')).toBe(false)
      expect(patterns[2].test('An admin logs in')).toBe(false)
    })

    it('passes no title as an option of the runner', async () => {
      const mocha = { rerunCommand: 'npx mocha --grep "{{testName}}"' }
      await testRunner.run(entry('--watch', 'a.js', mocha))
      const [, args] = vi.mocked(spawn).mock.calls[0]
      expect((args as string[]).at(-1)).toBe(String.raw`\--watch`)
    })

    it('gives a Selenium suite one process, whatever its titles hold', async () => {
      const mocha = { rerunCommand: 'npx mocha --grep "{{testName}}"' }
      const titles = [
        'costs $5',
        'version 1.2',
        'says "hi" now',
        String.raw`C:\temp (x|y)`
      ]
      await run([titles.map((title) => entry(title, 'a.js', mocha))])
      expect(spawn).toHaveBeenCalledTimes(1)
      const [, args] = vi.mocked(spawn).mock.calls[0]
      const pattern = new RegExp((args as string[]).at(-1)!)
      expect(titles.every((title) => pattern.test(title))).toBe(true)
      expect(pattern.test('costs $50')).toBe(false)
      expect(pattern.test('version 1 2')).toBe(false)
    })

    describe('Run all', () => {
      const suite = (title: string, file: string) => ({
        ...entry(title, file),
        entryType: 'suite' as const
      })
      const runAll = (
        groups: RunnerRequestBody[][],
        extra: Partial<RunnerRequestBody>
      ) =>
        testRunner.run({
          uid: '*',
          entryType: 'suite',
          runAll: true,
          groups,
          parallel: 3,
          ...extra
        })
      const envs = (name: string) =>
        vi.mocked(spawn).mock.calls.map(([, , options]) => options.env![name])

      it('gives WebdriverIO a worker for each suite of a file that holds several, beside the other files', async () => {
        await runAll(
          [[suite('A', 'a.ts')], [suite('B', 'a.ts')], [suite('C', 'c.ts')]],
          { framework: 'mocha', configFile: mockConfigPath }
        )
        expect(spawn).toHaveBeenCalledTimes(1)
        expect(spawned()[0]).toContain('--maxInstances 3')
        const [sent] = envs(REUSE_ENV.GROUPS)
        const { groups, others } = JSON.parse(sent!)
        expect(others).toBe(true)
        expect(
          groups.map(({ specFile }: { specFile: string }) => specFile)
        ).toEqual(['/test/specs/a.ts', '/test/specs/a.ts'])
      })

      it('leaves its files whole with one at a time, for Cucumber, and with specs of its own', async () => {
        const groups = [[suite('A', 'a.ts')], [suite('B', 'a.ts')]]
        const wdio = { framework: 'mocha', configFile: mockConfigPath }
        await runAll(groups, { ...wdio, parallel: 1 })
        await runAll(groups, { ...wdio, framework: 'cucumber' })
        vi.stubEnv(RUNNER_ENV.WDIO_INITIAL_SPECS, '/test/specs/a.ts')
        try {
          await runAll(groups, wdio)
        } finally {
          vi.unstubAllEnvs()
        }
        expect(envs(REUSE_ENV.GROUPS)).toEqual([
          undefined,
          undefined,
          undefined
        ])
      })

      it("starts the run's own command once for each share, of no more shares than suites", async () => {
        const commands = {
          launchCommand: 'npm test',
          parallelCommand: 'npm test'
        }
        await runAll([[suite('A', 'a.js')], [suite('B', 'b.js')]], commands)
        expect(spawned()).toEqual(['test', 'test'])
        expect(envs(REUSE_ENV.SHARE)).toEqual(['1/2', '2/2'])
        expect(envs(REUSE_ENV.PARALLEL_COMMAND)).toEqual([
          'npm test',
          'npm test'
        ])
      })

      it('tells a runner with workers of its own how many', async () => {
        await runAll([[suite('A', 'a.js')], [suite('B', 'b.js')]], {
          launchCommand: 'npm test',
          parallelCommand: 'jest --maxWorkers {{parallel}}'
        })
        expect(spawned()).toEqual(['--maxWorkers 3'])
        expect(envs(REUSE_ENV.SHARE)).toEqual([undefined])
      })
    })

    it('starts nothing more after a stop, and stops every process', async () => {
      const python = { rerunCommand: 'pytest {{testId}}' }
      await run(
        [
          [entry('a', 'a.py', python), entry('b', 'a.py', python)],
          [entry('c', 'c.py', python)],
          [entry('d', 'd.py', python)]
        ],
        2
      )
      testRunner.stop()
      expect(vi.mocked(kill).mock.calls.map(([pid]) => pid)).toEqual([
        1000, 1001
      ])
      children.forEach((child) => child.emit('close', null, 'SIGTERM'))
      await settle()
      expect(spawned()).toEqual(['a b', 'c'])
    })

    it('says so once it ended, for a suite that never reported', async () => {
      const told = vi.fn()
      testRunner.onEarlyExit(told)
      const python = { rerunCommand: 'pytest {{testId}}' }
      await run([[entry('a', 'a.py', python)], [entry('b', 'b.py', python)]])
      testRunner.consumeRerunChildFlag()
      testRunner.noteReport()
      children[0].emit('close', 0, null)
      await new Promise((resolve) => setTimeout(resolve, 600))
      expect(told).not.toHaveBeenCalled()
      children[1].emit('close', 4, null)
      await vi.waitFor(() => expect(told).toHaveBeenCalledOnce(), 2000)
      expect(told.mock.calls[0][0]).toContain('(exit code 4)')
      testRunner.onEarlyExit(() => {})
    })

    // Regression: a save that waited took its place at once, and the suite that never loaded ran for ever.
    it('says so before a run that waits for it starts', async () => {
      const told = vi.fn()
      testRunner.onEarlyExit(told)
      await run([[entry('a', 'a.py', { rerunCommand: 'pytest {{testId}}' })]])
      testRunner.consumeRerunChildFlag()
      testRunner.noteReport()
      const waiting = testRunner.rerunEnded()
      children[0].emit('close', 4, null)
      expect(await waiting).toBe(true)
      expect(told).toHaveBeenCalledOnce()
      testRunner.onEarlyExit(() => {})
    })

    it('goes on when one of them cannot be started', async () => {
      const told = vi.fn()
      testRunner.onEarlyExit(told)
      vi.mocked(fs.existsSync).mockReturnValue(false)
      await run([[entry('a', 'a.js', { framework: 'nightwatch' })]])
      await settle()
      expect(told).toHaveBeenCalledWith(
        expect.stringContaining('Cannot locate Nightwatch config')
      )
      testRunner.onEarlyExit(() => {})
    })
  })

  describe('registerConfigFile', () => {
    it('uses a worker-registered config path ahead of the default search', async () => {
      const registered = '/proj/wdio.BUILD.conf.ts'
      vi.mocked(fs.existsSync).mockImplementation(
        (p) => p === registered || p === mockConfigPath || p === MOCK_WDIO_BIN
      )
      const { testRunner: tr } = await import('../src/runner.js')
      tr.registerConfigFile(registered)

      vi.mocked(spawn).mockReturnValue(createMockChild())
      await tr.run({ uid: 'reg-1', entryType: 'test' })

      const args = vi.mocked(spawn).mock.calls.at(-1)![1] as string[]
      expect(args).toContain(registered)
    })

    it('ignores a non-existent path', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      const { testRunner: tr } = await import('../src/runner.js')
      tr.registerConfigFile('/does/not/exist.ts')

      // Internal state stays unchanged; tr.run still fails to locate any config
      // (no change in behaviour from non-existent path).
      await expect(tr.run({ uid: 'reg-2', entryType: 'test' })).rejects.toThrow(
        'Cannot locate WDIO config'
      )
    })
  })
})
