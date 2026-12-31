import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  configureSecretRedaction,
  DRIVER_ACTIVITY_MAX_HOLD_MS,
  RetryTracker,
  isDriverBusy,
  redactSecrets
} from '@wdio/devtools-core'
import { noteTypedIntoElement } from '../src/helpers/typed-input.js'
import { createRequire } from 'node:module'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as net from 'node:net'

import {
  stripAnsiCodes,
  detectLogLevel,
  createConsoleLogEntry,
  chromeLogLevelToLogLevel,
  generateStableUid,
  deterministicUid,
  resetSignatureCounters,
  getCallSourceFromStack,
  findTestLineInFile,
  isPortInUse,
  findFreePort,
  getRequestType
} from '../src/helpers/utils.js'
import { captureLaunchCommand } from '../src/helpers/launch-command.js'
import { SessionCapturer } from '../src/session.js'
import { captureOrReplaceCommand } from '../src/helpers/captureOrReplaceCommand.js'
import { rememberElementLocator } from '../src/helpers/element-locators.js'
import {
  patchSelenium,
  getDriverOriginals,
  getElementOriginals
} from '../src/driverPatcher.js'
import { RerunManager } from '../src/rerunManager.js'
import { SuiteManager } from '../src/helpers/suiteManager.js'
import { TestManager } from '../src/helpers/testManager.js'
import { TestReporter } from '../src/reporter.js'
import { LOG_SOURCES, PATCHED_SYMBOL, DEFAULTS } from '../src/constants.js'
import type { CapturedCommand, SuiteStats, TestStats } from '../src/types.js'

// Vitest runs this file in a worker of its own, while the cases below stand for a runner's process.
vi.mock('../src/helpers/sharedDashboard.js', async (original) => ({
  ...(await original<object>()),
  runnerPid: () => undefined
}))

// ───── helpers/utils ────────────────────────────────────────────────────────

describe('helpers/utils', () => {
  it('stripAnsiCodes removes color escape sequences', () => {
    expect(stripAnsiCodes('\x1b[31mred\x1b[0m')).toBe('red')
    expect(stripAnsiCodes('plain')).toBe('plain')
  })

  it('detectLogLevel matches keyword patterns, falling back to "log"', () => {
    expect(detectLogLevel('INFO: hello')).toBe('info')
    expect(detectLogLevel('warning: things')).toBe('warn')
    expect(detectLogLevel('ERROR boom')).toBe('error')
    expect(detectLogLevel('debug spew')).toBe('debug')
    expect(detectLogLevel('trace it')).toBe('trace')
    expect(detectLogLevel('plain message')).toBe('log')
    expect(detectLogLevel('\x1b[31mERROR\x1b[0m: ansi')).toBe('error')
  })

  it('createConsoleLogEntry stamps timestamp, type, args, and source', () => {
    const before = Date.now()
    const entry = createConsoleLogEntry('info', ['hello'])
    expect(entry.type).toBe('info')
    expect(entry.args).toEqual(['hello'])
    expect(entry.source).toBe(LOG_SOURCES.TEST)
    expect(entry.timestamp).toBeGreaterThanOrEqual(before)

    const browser = createConsoleLogEntry('log', ['x'], LOG_SOURCES.BROWSER)
    expect(browser.source).toBe(LOG_SOURCES.BROWSER)
  })

  it('chromeLogLevelToLogLevel maps WebDriver log levels to our levels', () => {
    expect(chromeLogLevelToLogLevel('SEVERE')).toBe('error')
    expect(chromeLogLevelToLogLevel('WARNING')).toBe('warn')
    expect(chromeLogLevelToLogLevel('INFO')).toBe('info')
    expect(chromeLogLevelToLogLevel('DEBUG')).toBe('debug')
    expect(chromeLogLevelToLogLevel('ANYTHING')).toBe('log')
    expect(chromeLogLevelToLogLevel({ name: 'severe' })).toBe('error')
    expect(chromeLogLevelToLogLevel({})).toBe('log')
  })

  it('generateStableUid is deterministic with counter-based disambiguation', () => {
    resetSignatureCounters()
    const a = generateStableUid('/spec.ts', 'same')
    const b = generateStableUid('/spec.ts', 'same')
    expect(a).not.toBe(b)
    expect(a).toMatch(/^stable-[0-9a-z]+$/)

    resetSignatureCounters()
    expect(generateStableUid('/spec.ts', 'same')).toBe(a)
  })

  it('deterministicUid yields identical output for identical parts', () => {
    expect(deterministicUid('a', 'b')).toBe(deterministicUid('a', 'b'))
    expect(deterministicUid('a', 'b')).not.toBe(deterministicUid('a', 'c'))
  })

  it('getCallSourceFromStack reports a user-code frame', () => {
    const { filePath, callSource } = getCallSourceFromStack()
    expect(callSource).toMatch(/:\d+$/)
    if (filePath) {
      expect(filePath).not.toContain('/node_modules/')
      expect(filePath).not.toContain('/dist/')
    }
  })

  describe('findTestLineInFile', () => {
    const tmpFiles: string[] = []
    const writeTmp = (contents: string) => {
      const p = path.join(
        os.tmpdir(),
        `selenium-devtools-test-${Date.now()}-${Math.random().toString(36).slice(2)}.ts`
      )
      fs.writeFileSync(p, contents)
      tmpFiles.push(p)
      return p
    }
    afterEach(() => {
      while (tmpFiles.length) {
        try {
          fs.unlinkSync(tmpFiles.pop()!)
        } catch {
          /* ignore */
        }
      }
    })

    it('locates it() and describe() blocks; safely handles misses and regex chars', () => {
      const itFile = writeTmp(
        [
          "describe('outer', () => {",
          "  it('does the thing', () => {})",
          '})'
        ].join('\n')
      )
      expect(findTestLineInFile(itFile, 'does the thing')).toBe(2)
      expect(findTestLineInFile(itFile, 'outer', 'suite')).toBe(1)
      expect(findTestLineInFile(itFile, 'not here')).toBeNull()

      const metaFile = writeTmp("it('a (b) [c]', () => {})")
      expect(findTestLineInFile(metaFile, 'a (b) [c]')).toBe(1)

      expect(
        findTestLineInFile(
          path.join(os.tmpdir(), `missing-${Date.now()}.ts`),
          'anything'
        )
      ).toBeNull()
    })
  })

  it('isPortInUse / findFreePort detect busy and free ports', async () => {
    const server = net.createServer()
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const busy = (server.address() as net.AddressInfo).port

    expect(await isPortInUse(busy, '127.0.0.1')).toBe(true)
    expect(await findFreePort(busy, '127.0.0.1')).toBeGreaterThan(busy)

    await new Promise<void>((r) => server.close(() => r()))
    expect(await isPortInUse(busy, '127.0.0.1')).toBe(false)
  })

  it('getRequestType maps MIME types and URL extensions to request kinds', () => {
    expect(getRequestType('/x', 'text/html')).toBe('document')
    expect(getRequestType('/x', 'text/css')).toBe('stylesheet')
    expect(getRequestType('/x', 'application/javascript')).toBe('script')
    expect(getRequestType('/x', 'image/png')).toBe('image')
    expect(getRequestType('/x', 'font/woff2')).toBe('font')
    expect(getRequestType('/x', 'application/json')).toBe('fetch')

    expect(getRequestType('/a.html')).toBe('document')
    expect(getRequestType('/a.css')).toBe('stylesheet')
    expect(getRequestType('/a.mjs')).toBe('script')
    expect(getRequestType('/a.PNG')).toBe('image')
    expect(getRequestType('/a.woff2')).toBe('font')
    expect(getRequestType('/api/data')).toBe('xhr')
  })

  it('captureLaunchCommand prefers npm/yarn/pnpm scripts, falls back to argv', () => {
    const env = { ...process.env }
    try {
      delete process.env.npm_command
      process.env.npm_lifecycle_event = 'test'
      process.env.npm_config_user_agent = 'npm/10.0.0'
      expect(captureLaunchCommand()).toBe('npm run test')

      process.env.npm_config_user_agent = 'pnpm/9.0.0'
      expect(captureLaunchCommand()).toBe('pnpm test')

      process.env.npm_config_user_agent = 'yarn/1.22.0'
      expect(captureLaunchCommand()).toBe('yarn test')

      delete process.env.npm_lifecycle_event
      expect(captureLaunchCommand()).toContain(process.argv0)
    } finally {
      process.env = env
    }
  })

  // Regression: the argv fallback joined arguments with spaces, so a spec path or --grep with a space split apart on Run all.
  it('captureLaunchCommand quotes each argument of the argv fallback', () => {
    const env = { ...process.env }
    const { argv, execArgv } = process
    try {
      process.env.npm_command = 'exec'
      process.execArgv = []
      process.argv = [argv[0], '/x/mocha', 'specs/my login.js', '--grep', 'a b']
      expect(captureLaunchCommand()).toBe(
        `${process.argv0} /x/mocha 'specs/my login.js' --grep 'a b'`
      )
    } finally {
      process.env = env
      process.argv = argv
      process.execArgv = execArgv
    }
  })

  // Regression: under `npx mocha` npm sets npm_lifecycle_event=npx, which was published as `npm run npx`.
  it('captureLaunchCommand replays argv under npx and pnpm exec, which run no script', () => {
    const env = { ...process.env }
    try {
      process.env.npm_command = 'exec'
      process.env.npm_lifecycle_event = 'npx'
      process.env.npm_config_user_agent = 'npm/11.0.0'
      expect(captureLaunchCommand()).not.toContain('npm run')
      expect(captureLaunchCommand()).toContain(process.argv0)

      delete process.env.npm_lifecycle_event
      process.env.npm_config_user_agent = 'pnpm/10.0.0'
      expect(captureLaunchCommand()).toContain(process.argv0)
    } finally {
      process.env = env
    }
  })
})

// ───── SessionCapturer ──────────────────────────────────────────────────────

describe('SessionCapturer', () => {
  it('initializes with empty buffers and is not reporting upstream', () => {
    const capturer = new SessionCapturer()
    try {
      expect(capturer.commandsLog).toEqual([])
      expect(capturer.consoleLogs).toEqual([])
      expect(capturer.networkRequests).toEqual([])
      expect(capturer.mutations).toEqual([])
      expect(capturer.isReportingUpstream).toBe(false)
      expect(capturer.isConnected()).toBe(false)
    } finally {
      capturer.cleanup()
    }
  })

  it('captureCommand stores entries with monotonic ids and serializes errors', async () => {
    const capturer = new SessionCapturer()
    try {
      const a = await capturer.captureCommand(
        'click',
        ['.btn'],
        'ok',
        undefined
      )
      const b = await capturer.captureCommand(
        'getText',
        ['.x'],
        'hi',
        new Error('boom')
      )
      expect(capturer.commandsLog).toHaveLength(2)
      expect(b._id).toBe(a._id! + 1)
      expect(a.command).toBe('click')
      expect(b.error).toMatchObject({ name: 'Error', message: 'boom' })
      expect(b.error?.stack).toBeDefined()
    } finally {
      capturer.cleanup()
    }
  })

  it('replaceCommand updates in place; appends a new one when id is unknown', async () => {
    const capturer = new SessionCapturer()
    try {
      const first = await capturer.captureCommand('click', [], 'a', undefined)
      await capturer.captureCommand('getText', [], 'b', undefined)

      const replaced = capturer.replaceCommand(
        first._id!,
        'click',
        ['.btn'],
        'updated',
        undefined
      )
      expect(capturer.commandsLog).toHaveLength(2)
      expect(capturer.commandsLog[0].result).toBe('updated')
      expect(capturer.commandsLog[0].args).toEqual(['.btn'])
      expect(replaced.oldTimestamp).toBeGreaterThan(0)

      const fresh = capturer.replaceCommand(
        999,
        'new',
        [],
        undefined,
        undefined
      )
      expect(capturer.commandsLog).toHaveLength(3)
      expect(fresh.oldTimestamp).toBe(0)
      expect(fresh.entry.command).toBe('new')
    } finally {
      capturer.cleanup()
    }
  })

  it('captures all four console methods, serializes objects, drops internal lines, and restores on cleanup', () => {
    const originalLog = console.log
    const capturer = new SessionCapturer()
    expect(console.log).not.toBe(originalLog)

    const start = capturer.consoleLogs.length
    console.log('msg')
    console.info('info-msg')
    console.warn('warn-msg')
    console.error('err-msg')
    console.log('payload', { id: 1, nested: { x: 2 } })
    console.log('{"level":30,"msg":"pino"}') // dropped — internal stream line
    console.log('[SESSION] internal marker') // dropped — internal stream line

    const captured = capturer.consoleLogs.slice(start)
    expect(captured.map((e) => e.type)).toEqual([
      'log',
      'info',
      'warn',
      'error',
      'log'
    ])
    expect(captured.every((e) => e.source === LOG_SOURCES.TEST)).toBe(true)
    expect(captured[4].args).toEqual(['payload', '{"id":1,"nested":{"x":2}}'])

    capturer.cleanup()
    expect(console.log).toBe(originalLog)
  })

  it('intercepts process.stdout/stderr writes as terminal logs and stops on cleanup', () => {
    const capturer = new SessionCapturer()
    const startLen = capturer.consoleLogs.length

    process.stdout.write('INFO: from stdout\n')
    process.stderr.write('ERROR: from stderr\n')

    const terminalLogs = capturer.consoleLogs
      .slice(startLen)
      .filter((e) => e.source === LOG_SOURCES.TERMINAL)
    expect(terminalLogs.length).toBeGreaterThanOrEqual(2)

    const afterCapture = capturer.consoleLogs.length
    capturer.cleanup()
    process.stdout.write('post-cleanup\n')
    expect(capturer.consoleLogs).toHaveLength(afterCapture)
  })

  it('captureSource reads files once and deduplicates; missing files are tolerated', async () => {
    const tmp = path.join(os.tmpdir(), `selenium-source-${Date.now()}.ts`)
    fs.writeFileSync(tmp, 'const x = 1')
    const capturer = new SessionCapturer()
    try {
      await capturer.captureSource(tmp)
      await capturer.captureSource(tmp)
      expect(capturer.sources.get(tmp)).toBe('const x = 1')
      expect(capturer.sources.size).toBe(1)

      await capturer.captureSource(
        path.join(os.tmpdir(), `nope-${Date.now()}.ts`)
      )
      expect(capturer.sources.size).toBe(1)
    } finally {
      fs.unlinkSync(tmp)
      capturer.cleanup()
    }
  })

  it('isNavigationCommand recognises selenium navigation method names', () => {
    const capturer = new SessionCapturer()
    try {
      for (const cmd of [
        'get',
        'navigate',
        'to',
        'back',
        'forward',
        'refresh'
      ]) {
        expect(capturer.isNavigationCommand(cmd)).toBe(true)
      }
      // `get*` readers and other non-navigating commands must not trigger
      // navigation re-capture — matching is exact, not a substring test.
      for (const cmd of [
        'click',
        'sendKeys',
        'isDisplayed',
        'getCurrentUrl',
        'getTitle',
        'getText',
        'getAttribute'
      ]) {
        expect(capturer.isNavigationCommand(cmd)).toBe(false)
      }
    } finally {
      capturer.cleanup()
    }
  })

  it('sendUpstream silently drops messages when no WebSocket is configured', () => {
    const capturer = new SessionCapturer()
    try {
      capturer.sendUpstream('metadata', { url: 'http://x' })
      expect(capturer.isReportingUpstream).toBe(false)
      // The drop must be silent: no buffered state, no entries in any
      // capture array, no thrown error.
      expect(capturer.consoleLogs).toEqual([])
      expect(capturer.commandsLog).toEqual([])
      expect(capturer.metadata).toBeUndefined()
    } finally {
      capturer.cleanup()
    }
  })

  it('takeScreenshot returns null when no driver is bound', async () => {
    const capturer = new SessionCapturer()
    try {
      expect(await capturer.takeScreenshot()).toBeNull()
    } finally {
      capturer.cleanup()
    }
  })
})

// ───── driverPatcher ────────────────────────────────────────────────────────

describe('driverPatcher', () => {
  const require = createRequire(import.meta.url)
  const sw = require('selenium-webdriver')
  const driverProto = sw.WebDriver.prototype
  const elementProto = sw.WebElement?.prototype
  const builderProto = sw.Builder.prototype

  // patchSelenium mutates the WebDriver/Builder prototypes in place. Stash
  // the unwrapped methods at module load and reinstall them before each test
  // so successive patches actually wrap again.
  const stash = {
    driverFns: {} as Record<string, any>,
    elementFns: {} as Record<string, any>,
    builderBuild: builderProto.build,
    driverQuit: driverProto.quit
  }
  for (const name of Object.getOwnPropertyNames(driverProto)) {
    const desc = Object.getOwnPropertyDescriptor(driverProto, name)
    if (desc && typeof desc.value === 'function') {
      stash.driverFns[name] = desc.value
    }
  }
  if (elementProto) {
    for (const name of Object.getOwnPropertyNames(elementProto)) {
      const desc = Object.getOwnPropertyDescriptor(elementProto, name)
      if (desc && typeof desc.value === 'function') {
        stash.elementFns[name] = desc.value
      }
    }
  }

  function resetPatchState() {
    delete (driverProto as any)[PATCHED_SYMBOL]
    if (elementProto) {
      delete (elementProto as any)[PATCHED_SYMBOL]
    }
    delete (builderProto as any)[PATCHED_SYMBOL]
    for (const [name, fn] of Object.entries(stash.driverFns)) {
      ;(driverProto as any)[name] = fn
    }
    if (elementProto) {
      for (const [name, fn] of Object.entries(stash.elementFns)) {
        ;(elementProto as any)[name] = fn
      }
    }
    builderProto.build = stash.builderBuild
    driverProto.quit = stash.driverQuit
  }

  beforeEach(() => resetPatchState())

  it('patches prototypes idempotently and populates the originals registry', () => {
    const hooks = { onDriverCreated: vi.fn(), onCommand: vi.fn() }
    expect(patchSelenium(hooks)).toBe(true)
    expect((driverProto as any)[PATCHED_SYMBOL]).toBe(true)
    expect((builderProto as any)[PATCHED_SYMBOL]).toBe(true)

    const wrappedBuild = builderProto.build
    patchSelenium(hooks)
    expect(builderProto.build).toBe(wrappedBuild)

    const originals = getDriverOriginals()
    expect(typeof originals.takeScreenshot).toBe('function')
    expect(typeof originals.executeScript).toBe('function')
    expect(typeof originals.manage).toBe('function')
    expect(typeof originals.getPageSource).toBe('function')
    const elOriginals = getElementOriginals()
    expect(typeof elOriginals.getText).toBe('function')
    expect(typeof elOriginals.getTagName).toBe('function')

    // Internal methods stay pristine — never reach onCommand.
    for (const m of ['execute', 'manage', 'switchTo', 'getSession']) {
      const fn = (driverProto as any)[m]
      if (typeof fn === 'function') {
        expect(fn).toBe(stash.driverFns[m])
      }
    }
  })

  // The native per-action capture reads the page source on every action; the
  // patched method would record each read as a row of the user's own.
  it('reads the page source through an original that records no command', async () => {
    const onCommand = vi.fn()
    patchSelenium({ onDriverCreated: vi.fn(), onCommand })
    const fakeDriver = Object.create(driverProto)
    ;(fakeDriver as any).execute = vi.fn(async () => '<hierarchy/>')

    await expect(getDriverOriginals().getPageSource!(fakeDriver)).resolves.toBe(
      '<hierarchy/>'
    )
    await new Promise((r) => setImmediate(r))
    expect(onCommand).not.toHaveBeenCalled()

    await (fakeDriver as any).getPageSource()
    await new Promise((r) => setImmediate(r))
    expect(onCommand).toHaveBeenCalled()
  })

  // A filmstrip poll issued while a command holds the driver queues in front of
  // it, or lands inside a click's dispatch. `settle` runs on every path, so the
  // window it closes must survive a resolve, a reject and a sync throw.
  it('holds the driver-activity window until a command settles', async () => {
    // The gate is module-scoped in core, so drop anything an earlier case left
    // open: jump past the hold bound and read once, which is what prunes it.
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + DRIVER_ACTIVITY_MAX_HOLD_MS + 1)
    isDriverBusy()
    vi.useRealTimers()
    ;(driverProto as any).click = function () {
      return Promise.resolve('ok')
    }
    ;(driverProto as any).clickBoom = function () {
      throw new Error('boom')
    }
    stash.driverFns.click = (driverProto as any).click
    stash.driverFns.clickBoom = (driverProto as any).clickBoom

    patchSelenium({ onDriverCreated: vi.fn(), onCommand: vi.fn() })
    const fakeDriver = Object.create(driverProto)

    const pending = (fakeDriver as any).click()
    expect(isDriverBusy()).toBe(true)
    await pending
    await new Promise((r) => setImmediate(r))
    expect(isDriverBusy()).toBe(false)

    // A command that throws synchronously settles too, so its window closes.
    expect(() => (fakeDriver as any).clickBoom()).toThrow('boom')
    expect(isDriverBusy()).toBe(false)

    for (const m of ['click', 'clickBoom']) {
      delete (driverProto as any)[m]
      delete stash.driverFns[m]
    }
  })

  // Without the document-start preload the collector is appended after a
  // navigation; left to race the test's next command it lost the keystrokes
  // typed before it landed, so the navigation waits for it.
  it('resolves a navigation to the test only once afterNavigation has run', async () => {
    const realGet = stash.driverFns.get
    ;(driverProto as any).get = function () {
      return Promise.resolve('navigated')
    }
    stash.driverFns.get = (driverProto as any).get
    const chained = Promise.resolve('handle')
    ;(driverProto as any).testChained = function () {
      return chained
    }
    stash.driverFns.testChained = (driverProto as any).testChained
    try {
      let release!: () => void
      const gate = new Promise<void>((r) => {
        release = r
      })
      const afterNavigation = vi.fn(() => gate)
      patchSelenium({
        onDriverCreated: vi.fn(),
        onCommand: vi.fn(),
        afterNavigation
      })
      const fakeDriver = Object.create(driverProto)

      let resolved = false
      const navigation = (fakeDriver as any)
        .get('https://x/')
        .then((v: unknown) => {
          resolved = true
          return v
        })
      await new Promise((r) => setImmediate(r))
      expect(afterNavigation).toHaveBeenCalledWith('get')
      expect(resolved).toBe(false)
      release()
      expect(await navigation).toBe('navigated')

      // Anything else hands back the original thenable, which chaining relies on.
      expect((fakeDriver as any).testChained()).toBe(chained)
    } finally {
      ;(driverProto as any).get = realGet
      stash.driverFns.get = realGet
      delete (driverProto as any).testChained
      delete stash.driverFns.testChained
    }
  })

  it('awaits beforeInput before an element input command reaches the driver', async () => {
    const order: string[] = []
    const realClick = stash.elementFns.click
    const realGetText = stash.elementFns.getText
    ;(elementProto as any).click = function () {
      order.push('click')
      return Promise.resolve()
    }
    ;(elementProto as any).getText = function () {
      order.push('getText')
      return Promise.resolve('t')
    }
    stash.elementFns.click = (elementProto as any).click
    stash.elementFns.getText = (elementProto as any).getText
    try {
      const beforeInput = vi.fn(async () => {
        order.push('focus')
      })
      patchSelenium({
        onDriverCreated: vi.fn(),
        onCommand: vi.fn(),
        beforeInput
      })
      const el = Object.create(elementProto as object) as any
      await el.click()
      await el.getText()
      expect(order).toEqual(['focus', 'click', 'getText'])
    } finally {
      ;(elementProto as any).click = realClick
      ;(elementProto as any).getText = realGetText
      stash.elementFns.click = realClick
      stash.elementFns.getText = realGetText
    }
  })

  it('reads a sendKeys field type before typing, so its row leaves already redacted', async () => {
    const secret = 'SuperSecretPassword!'
    const order: string[] = []
    const realSendKeys = stash.elementFns.sendKeys
    ;(elementProto as any).sendKeys = function () {
      order.push('sendKeys')
      return Promise.resolve()
    }
    stash.elementFns.sendKeys = (elementProto as any).sendKeys
    const sentArgs: unknown[] = []
    try {
      configureSecretRedaction()
      patchSelenium({
        onDriverCreated: vi.fn(),
        onCommand: (cmd) => sentArgs.push(redactSecrets(cmd.args)),
        beforeTyping: (element, args) =>
          noteTypedIntoElement(element, args, false)
      })
      const el = Object.create(elementProto as object) as any
      el.getProperty = async (name: string) => {
        order.push(`getProperty:${name}`)
        return 'password'
      }
      await el.sendKeys(secret)
      await new Promise((r) => setImmediate(r))
      expect(order).toEqual(['getProperty:type', 'sendKeys'])
      expect(sentArgs).toEqual([['••••']])
    } finally {
      configureSecretRedaction({ maskInputs: false })
      configureSecretRedaction()
      ;(elementProto as any).sendKeys = realSendKeys
      stash.elementFns.sendKeys = realSendKeys
    }
  })

  it('redacts a password sendKeys types in parts, joined as the driver types it', async () => {
    const driverArgs: unknown[] = []
    const realSendKeys = stash.elementFns.sendKeys
    ;(elementProto as any).sendKeys = function (...args: unknown[]) {
      driverArgs.push(args)
      return Promise.resolve()
    }
    stash.elementFns.sendKeys = (elementProto as any).sendKeys
    const sentArgs: unknown[] = []
    try {
      configureSecretRedaction()
      patchSelenium({
        onDriverCreated: vi.fn(),
        onCommand: (cmd) => sentArgs.push(redactSecrets(cmd.args)),
        beforeTyping: (element, args) =>
          noteTypedIntoElement(element, args, false)
      })
      const el = Object.create(elementProto as object) as any
      el.getProperty = async () => 'password'
      await el.sendKeys('SuperSecret', 'Password!')
      await new Promise((r) => setImmediate(r))
      expect(sentArgs).toEqual([['••••']])
      expect(driverArgs).toEqual([['SuperSecret', 'Password!']])
    } finally {
      configureSecretRedaction({ maskInputs: false })
      configureSecretRedaction()
      ;(elementProto as any).sendKeys = realSendKeys
      stash.elementFns.sendKeys = realSendKeys
    }
  })

  it('marks only the commands a driver.wait() condition issues', async () => {
    const realWait = (driverProto as any).wait
    ;(driverProto as any).wait = async function (condition: any) {
      const fn = typeof condition === 'function' ? condition : condition.fn
      await fn(this)
      await fn(this)
    }
    ;(driverProto as any).testRead = function () {
      return Promise.resolve('url')
    }
    stash.driverFns.testRead = (driverProto as any).testRead
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    try {
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      patchSelenium({ onDriverCreated: vi.fn(), onCommand })
      const fakeDriver = Object.create(driverProto)
      await (fakeDriver as any).testRead()
      // A command the test issues while the wait is pending is not one of its polls.
      const pending = (fakeDriver as any).wait((d: any) => d.testRead())
      await (fakeDriver as any).testRead()
      await pending
      await (fakeDriver as any).wait({
        fn: (d: any) => d.testRead(),
        description: () => 'c'
      })
      await new Promise((r) => setImmediate(r))
      const issued = onCommand.mock.calls
        .map(([cmd]) => cmd)
        .filter((cmd) => !cmd.wait)
      expect(issued.map((cmd) => cmd.waitScope !== undefined)).toEqual([
        false,
        true,
        false,
        true,
        true,
        true
      ])
    } finally {
      ;(driverProto as any).wait = realWait
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      delete (driverProto as any).testRead
      delete stash.driverFns.testRead
    }
  })

  it("keeps one scope for a wait nested in another wait's condition across the outer polls", async () => {
    const realWait = (driverProto as any).wait
    ;(driverProto as any).wait = async function (condition: any) {
      const fn = typeof condition === 'function' ? condition : condition.fn
      await fn(this)
      await fn(this)
    }
    ;(driverProto as any).testRead = function () {
      return Promise.resolve('url')
    }
    stash.driverFns.testRead = (driverProto as any).testRead
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    try {
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      patchSelenium({ onDriverCreated: vi.fn(), onCommand })
      const fakeDriver = Object.create(driverProto)
      await (fakeDriver as any).wait((d: any) =>
        d.wait((inner: any) => inner.testRead())
      )
      await new Promise((r) => setImmediate(r))
      const calls = onCommand.mock.calls.map(([cmd]) => cmd)
      const scopes = calls.filter((cmd) => !cmd.wait).map((c) => c.waitScope)
      expect(scopes).toHaveLength(4)
      expect(new Set(scopes).size).toBe(1)
      // The inner wait is one row on every outer poll, a child of the outer wait's row.
      const [outerScope] = calls.filter((c) => !c.waitScope).map((c) => c.wait)
      const innerRows = calls.filter((c) => c.wait && c.waitScope)
      expect(innerRows).toHaveLength(4)
      expect(new Set(innerRows.map((c) => c.wait)).size).toBe(1)
      expect(innerRows.every((c) => c.waitScope === outerScope)).toBe(true)
      expect(innerRows[0].wait).toBe(scopes[0])

      // Two different waits from the outer condition's branches keep their own scopes.
      onCommand.mockClear()
      let poll = 0
      await (fakeDriver as any).wait((d: any) =>
        poll++ === 0
          ? d.wait({ fn: (i: any) => i.testRead(), description: () => 'a' })
          : d.wait({ fn: (i: any) => i.testRead(), description: () => 'b' })
      )
      await new Promise((r) => setImmediate(r))
      const branches = onCommand.mock.calls
        .map(([cmd]) => cmd)
        .filter((cmd) => !cmd.wait)
        .map((cmd) => cmd.waitScope)
      expect(branches).toHaveLength(4)
      expect(new Set(branches).size).toBe(2)
    } finally {
      ;(driverProto as any).wait = realWait
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      delete (driverProto as any).testRead
      delete stash.driverFns.testRead
    }
  })

  // Regression: each outer poll re-sent the nested wait with a later start, which the reads it kept then preceded.
  it("keeps a nested wait's first start across the outer polls", async () => {
    const realWait = (driverProto as any).wait
    ;(driverProto as any).wait = async function (condition: any) {
      const fn = typeof condition === 'function' ? condition : condition.fn
      await fn(this)
      await fn(this)
    }
    ;(driverProto as any).testRead = function () {
      return Promise.resolve('url')
    }
    stash.driverFns.testRead = (driverProto as any).testRead
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    let clock = 1000
    const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 10))
    try {
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      patchSelenium({ onDriverCreated: vi.fn(), onCommand })
      const fakeDriver = Object.create(driverProto)
      await (fakeDriver as any).wait((d: any) =>
        d.wait((inner: any) => inner.testRead())
      )
      await new Promise((r) => setImmediate(r))
      const inner = onCommand.mock.calls
        .map(([cmd]) => cmd)
        .filter((c) => c.wait && c.waitScope)
      expect(inner.length).toBeGreaterThan(2)
      const [first] = inner
      expect(first.timestamp).toBe(first.startTime)
      expect(new Set(inner.map((c) => c.startTime))).toEqual(
        new Set([first.startTime])
      )
      expect(inner.at(-1)!.timestamp).toBeGreaterThan(first.startTime!)
    } finally {
      now.mockRestore()
      ;(driverProto as any).wait = realWait
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      delete (driverProto as any).testRead
      delete stash.driverFns.testRead
    }
  })

  it('reports a driver.wait() as one row named after its condition, sent running and replaced when it settles', async () => {
    const realWait = (driverProto as any).wait
    ;(driverProto as any).wait = async function (condition: any) {
      const value = await condition.fn(this)
      if (!value) {
        throw new Error('Wait timed out after 10ms')
      }
      return value
    }
    ;(driverProto as any).testFind = function (found: boolean) {
      return Promise.resolve(found ? ['el'] : [])
    }
    stash.driverFns.testFind = (driverProto as any).testFind
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    const condition = (found: boolean) => ({
      fn: (d: any) => d.testFind(found).then((els: string[]) => els[0]),
      description: () => 'for element to be located By(css selector, h1)'
    })
    try {
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      patchSelenium({ onDriverCreated: vi.fn(), onCommand })
      const fakeDriver = Object.create(driverProto)
      await (fakeDriver as any).wait(condition(true), 10)
      await new Promise((r) => setImmediate(r))
      // Sent running when called, its poll under it, then replaced once it passes.
      const [opened, found, passed] = onCommand.mock.calls.map(([c]) => c)
      expect(onCommand.mock.calls.map(([cmd]) => cmd.command)).toEqual([
        'wait',
        'testFind',
        'wait'
      ])
      expect(opened).toMatchObject({ running: true, error: undefined })
      expect(opened.timestamp).toBe(opened.startTime)
      expect(found.waitScope).toBe(opened.wait)
      expect(passed.wait).toBe(opened.wait)
      expect(passed.running).toBeUndefined()
      expect(passed).toMatchObject({ result: 'el', error: undefined })
      onCommand.mockClear()

      await expect(
        (fakeDriver as any).wait(condition(false), 10)
      ).rejects.toThrow('Wait timed out after 10ms')
      await new Promise((r) => setImmediate(r))
      const [, poll, failed] = onCommand.mock.calls.map(([c]) => c)
      expect(failed).toMatchObject({
        command: 'wait',
        args: ['for element to be located By(css selector, h1)', 10],
        error: expect.objectContaining({
          message: 'Wait timed out after 10ms'
        })
      })
      expect(failed.callSource).toContain('index.test.ts')

      // A description that cannot be stringified still leaves the failure its row.
      await expect(
        (fakeDriver as any).wait(
          { ...condition(false), description: () => Object.create(null) },
          10
        )
      ).rejects.toThrow('Wait timed out after 10ms')
      await new Promise((r) => setImmediate(r))
      expect(onCommand.mock.calls.at(-1)?.[0]).toMatchObject({
        command: 'wait',
        args: ['[object Object]', 10]
      })
      // The failed wait replaces its own row, which its poll names as parent.
      expect(failed.wait).toBe(poll.waitScope)
    } finally {
      ;(driverProto as any).wait = realWait
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      delete (driverProto as any).testFind
      delete stash.driverFns.testFind
    }
  })

  describe('a tracked selenium wait() keeps its own promise semantics', () => {
    const tracked = Symbol.for('@wdio/selenium-devtools/wait-tracked')
    let found = false
    let onCommand: ReturnType<typeof vi.fn<(cmd: CapturedCommand) => void>>
    let driver: any

    beforeEach(() => {
      found = false
      ;(driverProto as any).findElements = function () {
        return Promise.resolve(found ? [new sw.WebElement(this, 'el-1')] : [])
      }
      ;(elementProto as any).getText = function () {
        return Promise.resolve('Heading')
      }
      stash.driverFns.findElements = (driverProto as any).findElements
      stash.elementFns.getText = (elementProto as any).getText
      delete (driverProto as any)[tracked]
      onCommand = vi.fn<(cmd: CapturedCommand) => void>()
      patchSelenium({ onDriverCreated: vi.fn(), onCommand })
      driver = Object.create(driverProto)
    })

    afterEach(() => {
      delete (driverProto as any)[tracked]
      resetPatchState()
    })

    const located = () => sw.until.elementLocated(sw.By.css('h1'))

    it('rejects an awaited failure with the error the row carries', async () => {
      const err = await driver
        .wait(located(), 20, undefined, 5)
        .catch((e: unknown) => e)
      await new Promise((r) => setImmediate(r))
      expect((err as Error).name).toBe('TimeoutError')
      const rows = onCommand.mock.calls.map(([c]) => c).filter((c) => c.wait)
      // An element wait is named after its element, on the locator's selector.
      expect(rows.map((c) => [c.command, c.selector, c.args])).toEqual([
        ['waitForElementLocated', 'h1', ['h1', 20]],
        ['waitForElementLocated', 'h1', ['h1', 20]]
      ])
      expect(rows[1].error).toBe(err)
    })

    it('names a wait for an element to show after the element it found', async () => {
      found = true
      const heading = await driver.findElements(sw.By.css('#hero'))
      rememberElementLocator(heading[0], sw.By.css('#hero'))
      ;(elementProto as any).isDisplayed = () => Promise.resolve(true)
      stash.elementFns.isDisplayed = (elementProto as any).isDisplayed
      try {
        await driver.wait(sw.until.elementIsVisible(heading[0]), 100)
        await new Promise((r) => setImmediate(r))
        const waitRows = onCommand.mock.calls
          .map(([c]) => c)
          .filter((c) => c.wait)
        expect(waitRows.map((c) => [c.command, c.selector])).toEqual([
          ['waitForElementVisible', '#hero'],
          ['waitForElementVisible', '#hero']
        ])
      } finally {
        delete (elementProto as any).isDisplayed
        delete stash.elementFns.isDisplayed
      }
    })

    // Regression: the wrapper a locator wait returns is a new WebElementPromise, whose locator nothing had recorded.
    it('names a visibility wait on the element another wait located after its locator', async () => {
      found = true
      ;(elementProto as any).isDisplayed = () => Promise.resolve(true)
      stash.elementFns.isDisplayed = (elementProto as any).isDisplayed
      try {
        const el = driver.wait(located(), 100)
        await driver.wait(sw.until.elementIsVisible(el), 100)
        await new Promise((r) => setImmediate(r))
        const visible = onCommand.mock.calls
          .map(([c]) => c)
          .filter((c) => c.wait && c.command === 'waitForElementVisible')
        expect(visible.map((c) => c.selector)).toEqual(['h1', 'h1'])
      } finally {
        delete (elementProto as any).isDisplayed
        delete stash.elementFns.isDisplayed
      }
    })

    it('names a locator with no selector form after its condition', async () => {
      found = true
      await driver.wait(sw.until.elementLocated(sw.By.linkText('Home')), 100)
      await new Promise((r) => setImmediate(r))
      const [opened] = onCommand.mock.calls.map(([c]) => c)
      expect(opened.command).toBe('waitForElementLocated')
      expect(opened.selector).toBeUndefined()
      expect(opened.args[0]).toContain('link text')
    })

    it('leaves an unawaited failure unhandled, as selenium does', async () => {
      const runnerListeners = process.listeners('unhandledRejection')
      process.removeAllListeners('unhandledRejection')
      const unhandled: unknown[] = []
      const record = (reason: unknown) => unhandled.push(reason)
      process.on('unhandledRejection', record)
      try {
        driver.wait(located(), 10, undefined, 5)
        await new Promise((r) => setTimeout(r, 60))
      } finally {
        process.off('unhandledRejection', record)
        for (const listener of runnerListeners) {
          process.on('unhandledRejection', listener)
        }
      }
      expect(unhandled).toHaveLength(1)
      expect((unhandled[0] as Error).name).toBe('TimeoutError')
    })

    it('still chains element commands onto an element wait', async () => {
      found = true
      expect(await driver.wait(located(), 100).getText()).toBe('Heading')
    })

    it('reports an odd rejection value without replacing it', async () => {
      const odd = Object.create(null)
      const err = await driver
        .wait(() => Promise.reject(odd), 100)
        .catch((e: unknown) => e)
      await new Promise((r) => setImmediate(r))
      expect(err).toBe(odd)
      const row = onCommand.mock.calls
        .map(([c]) => c)
        .find((c) => c.command === 'wait' && c.error)
      expect(row?.args).toEqual(['[Function]', 100])
      expect(row?.error?.message).toBe('[object Object]')
    })
  })

  it("keeps each of a wait condition's reads on a row of its own across polls", async () => {
    const realWait = (driverProto as any).wait
    ;(driverProto as any).wait = async function (condition: any) {
      for (let poll = 0; poll < 3; poll++) {
        await condition.fn(this)
      }
    }
    ;(elementProto as any).getText = function (this: { text: string }) {
      return Promise.resolve(this.text)
    }
    stash.elementFns.getText = (elementProto as any).getText
    const commands: CapturedCommand[] = []
    const capturer = new SessionCapturer({})
    try {
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      patchSelenium({
        onDriverCreated: vi.fn(),
        onCommand: (cmd) => commands.push(cmd)
      })
      const driver = Object.create(driverProto)
      const element = (selector: string, text: string) => {
        const el = Object.assign(Object.create(elementProto), { text })
        rememberElementLocator(el, sw.By.css(selector))
        return el
      }
      const a = element('#a', 'A')
      const b = element('#b', 'B')
      await driver.wait({
        fn: async () => (await a.getText()) === (await b.getText()),
        description: () => 'a matches b'
      })
      await new Promise((r) => setImmediate(r))
      const retryTracker = new RetryTracker()
      for (const cmd of commands) {
        await captureOrReplaceCommand({
          capturer,
          retryTracker,
          test: { uid: 't' } as TestStats,
          cmd
        })
      }
      // Six reads, and the wait's own row sent running then replaced.
      expect(commands).toHaveLength(8)
      const [waitRow] = capturer.commandsLog
      expect(
        capturer.commandsLog.map(({ command, selector, result, parentId }) => ({
          command,
          selector,
          result,
          parentId
        }))
      ).toEqual([
        {
          command: 'wait',
          selector: undefined,
          result: undefined,
          parentId: undefined
        },
        {
          command: 'getText',
          selector: '#a',
          result: 'A',
          parentId: waitRow.id
        },
        {
          command: 'getText',
          selector: '#b',
          result: 'B',
          parentId: waitRow.id
        }
      ])
    } finally {
      capturer.cleanup()
      ;(driverProto as any).wait = realWait
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
    }
  })

  it('gives a wait poll fired from a timer no call source, so it can fold into the first', async () => {
    const realWait = (driverProto as any).wait
    ;(driverProto as any).testRead = function () {
      return Promise.resolve('url')
    }
    stash.driverFns.testRead = (driverProto as any).testRead
    // Like selenium's own: the timer calls the condition with no spec frame on the stack.
    ;(driverProto as any).wait = function (condition: any) {
      return new Promise((resolve) => {
        setTimeout(condition.fn, 0, this)
        setTimeout(resolve, 5)
      })
    }
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    try {
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      patchSelenium({ onDriverCreated: vi.fn(), onCommand })
      const fakeDriver = Object.create(driverProto)
      await (fakeDriver as any).wait({
        fn: Function.prototype.call.bind((fakeDriver as any).testRead),
        description: () => 'c'
      })
      await new Promise((r) => setImmediate(r))
      const poll = onCommand.mock.calls.map(([c]) => c).find((c) => !c.wait)!
      expect(poll.command).toBe('testRead')
      expect(poll.waitScope).toBeDefined()
      expect(poll.callSource).toBeUndefined()
    } finally {
      ;(driverProto as any).wait = realWait
      delete (driverProto as any)[
        Symbol.for('@wdio/selenium-devtools/wait-tracked')
      ]
      delete (driverProto as any).testRead
      delete stash.driverFns.testRead
    }
  })

  it('captures sync, async, and throwing wrapper invocations through onCommand', async () => {
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    ;(driverProto as any).testSync = function (n: number) {
      return n * 2
    }
    ;(driverProto as any).testAsync = function () {
      return Promise.resolve('async-result')
    }
    ;(driverProto as any).testThrow = function () {
      throw new Error('sync boom')
    }
    stash.driverFns.testSync = (driverProto as any).testSync
    stash.driverFns.testAsync = (driverProto as any).testAsync
    stash.driverFns.testThrow = (driverProto as any).testThrow

    patchSelenium({ onDriverCreated: vi.fn(), onCommand })
    const fakeDriver = Object.create(driverProto)

    expect((fakeDriver as any).testSync(5)).toBe(10)
    let last = onCommand.mock.calls.at(-1)![0]
    expect(last).toMatchObject({
      command: 'testSync',
      args: [5],
      result: 10,
      fromElement: false
    })

    const asyncResult = await (fakeDriver as any).testAsync()
    await new Promise((r) => setImmediate(r))
    expect(asyncResult).toBe('async-result')
    last = onCommand.mock.calls.at(-1)![0]
    expect(last.result).toBe('async-result')
    expect(last.error).toBeUndefined()

    expect(() => (fakeDriver as any).testThrow()).toThrow('sync boom')
    last = onCommand.mock.calls.at(-1)![0]
    expect(last.error?.message).toBe('sync boom')
    expect(last.result).toBeUndefined()

    for (const m of ['testSync', 'testAsync', 'testThrow']) {
      delete (driverProto as any)[m]
      delete stash.driverFns[m]
    }
  })

  it('runs onBeforeQuit before original quit, and onBeforeBuild/onDriverCreated around build', async () => {
    const order: string[] = []

    const originalQuit = vi.fn(async () => {
      order.push('original-quit')
    })
    ;(driverProto as any).quit = originalQuit
    stash.driverQuit = originalQuit

    const fakeDriverObj = { __fake: true }
    builderProto.build = vi.fn(function () {
      order.push('original-build')
      return fakeDriverObj
    }) as any
    stash.builderBuild = builderProto.build

    const onDriverCreated = vi.fn(() => {
      order.push('created')
    })
    patchSelenium({
      onBeforeBuild: vi.fn(() => order.push('before-build')),
      onDriverCreated,
      onCommand: vi.fn(),
      onBeforeQuit: vi.fn(async () => {
        order.push('before-quit')
      })
    })

    const builder = Object.create(builderProto)
    const result = builderProto.build.call(builder)
    expect(result).toBe(fakeDriverObj)
    expect(onDriverCreated).toHaveBeenCalledWith(fakeDriverObj)

    const fakeDriver = Object.create(driverProto)
    await (fakeDriver as any).quit()

    expect(order).toEqual([
      'before-build',
      'original-build',
      'created',
      'before-quit',
      'original-quit'
    ])
  })

  it('threads the locator that produced an element onto its element commands', async () => {
    const onCommand = vi.fn<(cmd: CapturedCommand) => void>()
    // One find per element, each resolving to its own handle — the shape
    // `findElement(By.id('username')).sendKeys(…)` and `await find(...)` produce.
    const elements = new Map<string, any>([
      ['#username', new sw.WebElement({}, 'el-user')],
      ['#password', new sw.WebElement({}, 'el-pass')]
    ])
    ;(driverProto as any).findElement = function (locator: any) {
      const el = elements.get(
        `#${locator.value.replace(/^\*\[id="|"\]$/g, '')}`
      )
      return new sw.WebElementPromise(this, Promise.resolve(el))
    }
    ;(elementProto as any).click = function () {
      return Promise.resolve()
    }
    ;(elementProto as any).sendKeys = function () {
      return Promise.resolve()
    }
    patchSelenium({ onDriverCreated: vi.fn(), onCommand })
    const driver = Object.create(driverProto)

    // Chained: the command runs against the promise, before the element exists.
    await (driver as any).findElement(sw.By.id('username')).sendKeys('tomsmith')
    // Awaited: the handle is a different object, and the find that produced it is
    // no longer the most recent one — a "last selector" scheme would say #password.
    const user = await (driver as any).findElement(sw.By.id('username'))
    await (driver as any).findElement(sw.By.id('password'))
    await user.click()
    await new Promise((r) => setImmediate(r))

    const selectorsByCommand = onCommand.mock.calls
      .map(([cmd]) => cmd)
      .filter((cmd) => cmd.fromElement)
      .map((cmd) => [cmd.command, cmd.selector])
    expect(selectorsByCommand).toEqual([
      ['sendKeys', '#username'],
      ['click', '#username']
    ])
    // A driver-level command owns its args and must not claim an element locator.
    const find = onCommand.mock.calls
      .map(([cmd]) => cmd)
      .find((cmd) => cmd.command === 'findElement')
    expect(find?.selector).toBeUndefined()
  })
})

// ───── RerunManager ─────────────────────────────────────────────────────────

describe('RerunManager', () => {
  const originalEnv = { ...process.env }
  const originalArgv = [...process.argv]
  const originalFlags = process.execArgv

  beforeEach(() => {
    process.env = { ...originalEnv }
    process.execArgv = []
  })
  afterEach(() => {
    process.env = { ...originalEnv }
    process.argv = [...originalArgv]
    process.execArgv = originalFlags
  })

  it('launchCommand surfaces the npm script the user ran', () => {
    delete process.env.npm_command
    process.env.npm_lifecycle_event = 'example:mocha'
    process.env.npm_config_user_agent = 'npm/10.0.0'
    expect(new RerunManager('mocha').launchCommand).toBe(
      'npm run example:mocha'
    )
  })

  // Regression: a rerun child derived Run all from its own narrowed argv, so Run all replayed the rerun's filter.
  it('launchCommand inherits the Run-all command a rerun was spawned with', () => {
    process.argv = ['node', 'mocha', 'spec.js', '--grep', 'one test']
    process.env.DEVTOOLS_APP_REUSE = '1'
    process.env.DEVTOOLS_RERUN_LAUNCH_COMMAND = 'npx mocha spec.js'
    expect(new RerunManager('mocha').launchCommand).toBe('npx mocha spec.js')

    delete process.env.DEVTOOLS_APP_REUSE
    expect(new RerunManager('mocha').launchCommand).not.toBe(
      'npx mocha spec.js'
    )
  })

  it('parallelCommand is Mocha as it was started, without the npm script around it, and tells the others how many workers to start', () => {
    process.argv = ['node', '/bin/runner.js', 'a.js']
    // This test runs in a Vitest worker, which would read as one of the runner's.
    process.env.VITEST_POOL_ID = ''
    // Several at once would each run the script's other steps, such as a build.
    delete process.env.npm_command
    process.env.npm_lifecycle_event = 'test'
    expect(new RerunManager('mocha').parallelCommand).toBe(
      `${process.argv0} /bin/runner.js a.js`
    )
    expect(new RerunManager('jest').parallelCommand).toBe(
      `${process.argv0} /bin/runner.js a.js --maxWorkers {{parallel}}`
    )
    expect(new RerunManager('cucumber').parallelCommand).toBe(
      `${process.argv0} /bin/runner.js a.js --parallel {{parallel}}`
    )
  })

  it('parallelCommand is left out for a run that set its own number of workers', () => {
    process.env.VITEST_POOL_ID = ''
    const own = (runner: string, ...args: string[]) => {
      process.argv = ['node', '/bin/runner.js', ...args]
      return new RerunManager(runner).parallelCommand
    }
    expect(own('jest', '-i')).toBeUndefined()
    expect(own('jest', '-w4')).toBeUndefined()
    expect(own('jest', '--maxWorkers=2')).toBeUndefined()
    expect(own('jest', '--testNamePattern', 'a b')).toBeUndefined()
    expect(own('cucumber', '--parallel', '2')).toBeUndefined()
    expect(own('jest', '--watchman=false')).toContain('{{parallel}}')
  })

  it('parallelCommand is the one a rerun was started with, not its own', () => {
    process.env.DEVTOOLS_APP_REUSE = '1'
    expect(new RerunManager('jest').parallelCommand).toBeUndefined()
    process.env.DEVTOOLS_RERUN_PARALLEL_COMMAND =
      'jest --maxWorkers {{parallel}}'
    expect(new RerunManager('jest').parallelCommand).toBe(
      'jest --maxWorkers {{parallel}}'
    )
  })

  it('rerunTemplate uses the correct filter flag per runner and returns undefined for unknown ones', () => {
    process.argv = ['node', '/path/to/test.js']
    expect(new RerunManager('mocha').rerunTemplate).toContain(
      '--grep "{{testName}}"'
    )
    expect(new RerunManager('jest').rerunTemplate).toContain(
      '--testNamePattern "{{testName}}"'
    )
    expect(new RerunManager('vitest').rerunTemplate).toContain(
      '-t "{{testName}}"'
    )
    expect(new RerunManager('cucumber').rerunTemplate).toContain(
      '--name "{{testName}}"'
    )
    expect(new RerunManager('jasmine').rerunTemplate).toBeUndefined()
  })

  it('rerunTemplate returns the user-supplied override verbatim', () => {
    const mgr = new RerunManager('mocha')
    mgr.configure('npm test -- --grep "{{testName}}"')
    expect(mgr.rerunTemplate).toBe('npm test -- --grep "{{testName}}"')
  })

  it('rerunTemplate strips inherited filter flags so reruns do not stack', () => {
    process.argv = [
      'node',
      '/path/to/jest.js',
      '--testNamePattern',
      'old',
      '-t',
      'stale',
      '--testNamePattern=also-stale',
      'spec.test.ts'
    ]
    const tpl = new RerunManager('jest').rerunTemplate!
    expect(tpl).not.toContain('old')
    expect(tpl).not.toContain('stale')
    expect(tpl).not.toContain('also-stale')
    expect(tpl).toContain('--testNamePattern "{{testName}}"')
  })

  it('rerunTemplate shell-quotes paths with spaces and escapes embedded single quotes', () => {
    process.argv = ['node', '/path with spaces/test runner.js', "/weird'path"]
    const tpl = new RerunManager('mocha').rerunTemplate!
    expect(tpl).toContain("'/path with spaces/test runner.js'")
    expect(tpl).toContain("'\\''")
  })
})

// ───── SuiteManager / TestManager / TestReporter ────────────────────────────

function makeSuite(overrides: Partial<SuiteStats> = {}): SuiteStats {
  return {
    uid: 'suite-1',
    cid: '0-0',
    title: 'Suite',
    fullTitle: 'Suite',
    file: '/tmp/spec.ts',
    type: 'suite',
    start: new Date(),
    state: 'running',
    end: null,
    tests: [],
    suites: [],
    hooks: [],
    _duration: 0,
    ...overrides
  }
}

function makeTest(overrides: Partial<TestStats> = {}): TestStats {
  return {
    uid: 'test-1',
    cid: '0-0',
    title: 'a test',
    fullTitle: 'Suite > a test',
    parent: 'suite-1',
    state: 'running',
    start: new Date(),
    end: null,
    type: 'test',
    file: '/tmp/spec.ts',
    retries: 0,
    _duration: 0,
    hooks: [],
    ...overrides
  }
}

describe('TestReporter', () => {
  it('emits the suite payload on registration and deduplicates by uid', () => {
    const report = vi.fn()
    const reporter = new TestReporter(report)
    const suite = makeSuite()

    reporter.onSuiteStart(suite)
    reporter.onSuiteStart(suite)
    expect(reporter.report).toHaveLength(1)
    expect(report).toHaveBeenCalled()
    expect(report.mock.calls[0][0]).toEqual([{ 'suite-1': suite }])
  })

  it('onTestStart/onTestEnd replace the matching entry inside its parent suite', () => {
    const reporter = new TestReporter(vi.fn())
    const suite = makeSuite({ tests: [makeTest({ state: 'pending' })] })
    reporter.onSuiteStart(suite)

    reporter.onTestStart(makeTest({ state: 'running' }))
    expect((suite.tests[0] as TestStats).state).toBe('running')

    reporter.onTestEnd(makeTest({ state: 'passed' }))
    expect((suite.tests[0] as TestStats).state).toBe('passed')
  })

  it('clearExecutionData empties allSuites; updateUpstream swaps the sink; updateSuites with no suites is a no-op', () => {
    const report = vi.fn()
    const reporter = new TestReporter(report)
    reporter.onSuiteStart(makeSuite())
    expect(reporter.report).toHaveLength(1)

    reporter.clearExecutionData()
    expect(reporter.report).toEqual([])

    report.mockClear()
    reporter.updateSuites()
    expect(report).not.toHaveBeenCalled()

    const next = vi.fn()
    reporter.updateUpstream(next)
    reporter.onSuiteStart(makeSuite({ uid: 'suite-2' }))
    expect(next).toHaveBeenCalled()
  })
})

describe('SuiteManager', () => {
  function setup() {
    const report = vi.fn()
    const reporter = new TestReporter(report)
    const mgr = new SuiteManager(reporter)
    return { mgr, reporter, report }
  }

  it('creates the root suite once and reuses it; getCurrentParent follows the open scenario sub-suite', () => {
    const { mgr } = setup()
    const root = mgr.getOrCreateRootSuite('/spec.ts', 'Suite')
    expect(mgr.getOrCreateRootSuite('/spec.ts', 'Suite')).toBe(root)
    expect(mgr.getCurrentParent()).toBe(root)

    const scenario = mgr.startScenarioSuite('Scenario', '/spec.ts')!
    expect(scenario.parent).toBe(root.uid)
    expect(root.suites).toContain(scenario)
    expect(mgr.getCurrentParent()).toBe(scenario)

    mgr.endScenarioSuite('passed')
    expect(scenario.state).toBe('passed')
    expect(scenario.end).not.toBeNull()
    expect(mgr.getCurrentParent()).toBe(root)
  })

  it('startScenarioSuite returns null without a root; endScenarioSuite is a no-op without a scenario', () => {
    const { mgr } = setup()
    expect(mgr.startScenarioSuite('orphan', '/x.ts')).toBeNull()
    const root = mgr.getOrCreateRootSuite('/spec.ts', 'Suite')
    // endScenarioSuite when no scenario is open must NOT mark the root as
    // ended — the root is still the currentParent and is logically open.
    mgr.endScenarioSuite('passed')
    expect(root.end).toBeNull()
    expect(root.state).toBe('running')
    expect(mgr.getCurrentParent()).toBe(root)
  })

  it('publishes a root only once asked, then emits a title change only when something actually changed', () => {
    const { mgr, report } = setup()
    const root = mgr.getOrCreateRootSuite('/spec.ts', 'Old')
    expect(report).not.toHaveBeenCalled()
    mgr.publishRoot()
    expect(report).toHaveBeenCalled()
    report.mockClear()
    mgr.setRootSuiteTitle('New', '/spec.ts:42')
    expect(root.title).toBe('New')
    expect(root.callSource).toBe('/spec.ts:42')
    expect(report).toHaveBeenCalled()

    report.mockClear()
    mgr.setRootSuiteTitle('New', '/spec.ts:42')
    expect(report).not.toHaveBeenCalled()
  })

  it('finalize derives pass/fail from direct tests and from nested sub-suites', () => {
    const a = setup()
    const root = a.mgr.getOrCreateRootSuite('/spec.ts', 'Suite')
    root.tests.push({ ...makeTest({ uid: 't1' }), state: 'passed' })
    root.tests.push({ ...makeTest({ uid: 't2' }), state: 'passed' })
    a.mgr.finalize()
    expect(root.state).toBe('passed')

    const b = setup()
    const root2 = b.mgr.getOrCreateRootSuite('/spec.ts', 'Suite2')
    root2.tests.push({ ...makeTest({ uid: 't1' }), state: 'failed' })
    b.mgr.finalize()
    expect(root2.state).toBe('failed')

    const c = setup()
    const root3 = c.mgr.getOrCreateRootSuite('/spec.ts', 'Feature')
    c.mgr.startScenarioSuite('S', '/spec.ts')
    c.mgr.endScenarioSuite('failed')
    c.mgr.finalize()
    expect(root3.state).toBe('failed')
  })

  it('reset clears rootSuite and currentParent', () => {
    const { mgr } = setup()
    mgr.getOrCreateRootSuite('/spec.ts', 'Suite')
    mgr.reset()
    expect(mgr.getRootSuite()).toBeNull()
    expect(mgr.getCurrentParent()).toBeNull()
  })
})

describe('TestManager', () => {
  function setup() {
    resetSignatureCounters()
    const reporter = new TestReporter(vi.fn())
    const suiteManager = new SuiteManager(reporter)
    const rootSuite = suiteManager.getOrCreateRootSuite('/spec.ts', 'Suite')
    const mgr = new TestManager(rootSuite, reporter, suiteManager)
    return { mgr, suiteManager, reporter, rootSuite }
  }

  it('session mode lazily creates one synthetic test, reused on subsequent calls', () => {
    const { mgr } = setup()
    const t = mgr.getOrEnsureTest()!
    expect(t.title).toBe(DEFAULTS.SESSION_TITLE)
    expect(t.state).toBe('running')
    expect(mgr.getOrEnsureTest()).toBe(t)
    expect(mgr.ensureSessionTest()).toBe(t)
  })

  it('startMarkedTest ends the synthetic test and auto-ends the previous marked test', () => {
    const { mgr, rootSuite } = setup()
    const synthetic = mgr.ensureSessionTest()
    expect(rootSuite.tests).toContain(synthetic)

    const first = mgr.startMarkedTest('first', { callSource: '/spec.ts:10' })
    expect(first.title).toBe('first')
    expect(first.callSource).toBe('/spec.ts:10')
    expect(synthetic.state).toBe('passed')
    expect(synthetic.end).not.toBeNull()
    expect(rootSuite.tests).toContain(first)

    const second = mgr.startMarkedTest('second')
    expect(first.state).toBe('passed')
    expect(first.end).not.toBeNull()
    expect(mgr.getCurrentTest()).toBe(second)
  })

  it('endCurrent stamps state/end/duration; orphan commands attach to the last marked test', () => {
    const { mgr } = setup()
    const t = mgr.startMarkedTest('one')
    mgr.endCurrent('failed')
    expect(t.state).toBe('failed')
    expect(t.end).not.toBeNull()
    expect(t._duration).toBeGreaterThanOrEqual(0)
    expect(mgr.getCurrentTest()).toBeNull()
    expect(mgr.getOrEnsureTest()).toBe(t)
  })

  it('finalizeSession passes a still-running test, preserves terminal states, and no-ops when idle', () => {
    const a = setup()
    const t1 = a.mgr.startMarkedTest('one')
    a.mgr.finalizeSession()
    expect(t1.state).toBe('passed')
    expect(t1.end).not.toBeNull()
    expect(a.mgr.getCurrentTest()).toBeNull()

    const b = setup()
    const t2 = b.mgr.startMarkedTest('one')
    t2.state = 'failed'
    b.mgr.finalizeSession()
    expect(t2.state).toBe('failed')
    expect(b.mgr.getCurrentTest()).toBeNull()

    // Idle finalize must not invent a synthetic test or mutate suite state.
    const c = setup()
    c.mgr.finalizeSession()
    expect(c.mgr.getCurrentTest()).toBeNull()
    expect(c.rootSuite.tests).toEqual([])
  })

  it('startMarkedTest attaches to the open scenario sub-suite when one is active', () => {
    const { mgr, suiteManager } = setup()
    const scenario = suiteManager.startScenarioSuite('Scenario', '/spec.ts')!
    const step = mgr.startMarkedTest('step 1')
    expect(step.parent).toBe(scenario.uid)
    expect(scenario.tests).toContain(step)
  })
})
