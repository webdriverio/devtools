import { afterEach, describe, expect, it, vi } from 'vitest'
import { RetryTracker } from '@wdio/devtools-core'
import { getDriverOriginals } from '../src/driverPatcher.js'
import {
  handleOnCommand,
  type OnCommandCtx
} from '../src/helpers/commandPostActions.js'
import { SuiteManager } from '../src/helpers/suiteManager.js'
import { TestManager } from '../src/helpers/testManager.js'
import { TestReporter } from '../src/reporter.js'
import { asCapture } from '../src/row-shots.js'
import { SessionCapturer } from '../src/session.js'
import type { CapturedCommand } from '../src/types.js'

const CHROME = { browserName: 'chrome', browserVersion: '159.0.0.0' }
const capturers: SessionCapturer[] = []

afterEach(() => {
  delete getDriverOriginals().takeScreenshot
  delete getDriverOriginals().getWindowHandle
  capturers.splice(0).forEach((c) => c.cleanup())
})

const named = (name: string, parameters: object = {}) => ({
  getName: () => name,
  getParameters: () => parameters
})

/** A patched driver whose BiDi screenshots end when told to, and everything that reached it, in order. */
async function liveDriver(capabilities: object = CHROME) {
  const reached: string[] = []
  const answers: ((reply: object) => void)[] = []
  let onMessage: (raw: unknown) => void = () => {}
  const bidi = {
    subscribe: vi.fn(),
    socket: {
      on: (_event: string, listener: typeof onMessage) => {
        onMessage = listener
      }
    },
    send: ({ method }: { method: string }) => {
      if (method !== 'browsingContext.captureScreenshot') {
        return Promise.resolve({ result: {} })
      }
      reached.push('bidi shot')
      return new Promise((resolve) => answers.push(resolve))
    }
  }
  const proto = {
    execute(command: { getName: () => string }) {
      reached.push(command.getName())
      return Promise.resolve()
    }
  }
  const session = {}
  const members = {
    getBidi: async () => bidi,
    getSession: async () => session
  }
  // `build()` returns one object and awaiting it gives the test another, sharing only the session.
  const built = Object.assign(Object.create(proto) as typeof proto, members)
  const driver = Object.assign(Object.create(proto) as typeof proto, members)
  getDriverOriginals().getWindowHandle = async () => 'window-1'
  getDriverOriginals().takeScreenshot = async () => {
    reached.push('classic shot')
    return 'CLASSIC'
  }
  const capturer = new SessionCapturer({}, built as never)
  capturers.push(capturer)
  capturer.metadata = { capabilities } as never
  await capturer.startRowShots(built as never)
  return {
    driver,
    capturer,
    reached,
    answer: (data = 'SHOT') => answers.shift()!({ result: { data } }),
    dialog: (event: 'Opened' | 'Closed') =>
      onMessage(
        JSON.stringify({
          method: `browsingContext.userPrompt${event}`,
          params: { context: 'window-1' }
        })
      )
  }
}

function runCommand(capturer: SessionCapturer, command: string) {
  const reporter = new TestReporter(vi.fn())
  const suites = new SuiteManager(reporter)
  const root = suites.getOrCreateRootSuite('app.spec.ts', 'Suite')
  vi.spyOn(capturer, 'drainAfterLiveCommand').mockResolvedValue()
  const cmd: CapturedCommand = {
    command,
    fromElement: true,
    args: [],
    timestamp: 1,
    startTime: 0,
    result: undefined,
    error: undefined,
    callSource: undefined
  }
  return handleOnCommand(
    {
      sessionCapturer: capturer,
      testManager: new TestManager(root, reporter, suites),
      retryTracker: new RetryTracker(),
      options: { captureScreenshots: true, mode: 'live' },
      finalized: false,
      driver: undefined,
      actionSnapshots: [],
      snapshotCaptures: []
    } as unknown as OnCommandCtx,
    cmd
  )
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('a live row screenshot', () => {
  it("lets the test's next commands run beside a read's shot, and drops the one a click left no time for", async () => {
    const { driver, capturer, reached } = await liveDriver()
    const handled = runCommand(capturer, 'getText')
    // As a test does: the next commands are issued in the same turn the read resolved in.
    const read = driver.execute(named('getElementText'))
    const click = driver.execute(named('clickElement'))
    await Promise.all([handled, read, click])
    expect(reached).toEqual(['getElementText', 'clickElement'])
    await capturer.settleRowShots()
    expect(capturer.commandsLog[0]?.screenshot).toBeUndefined()
  })

  it('holds a click until the picture of the page just loaded is taken', async () => {
    const { driver, capturer, reached, answer } = await liveDriver()
    await runCommand(capturer, 'get')
    const click = driver.execute(named('clickElement'))
    await tick()
    expect(reached).toEqual(['bidi shot'])
    answer()
    await click
    await capturer.settleRowShots()
    expect(reached).toEqual(['bidi shot', 'clickElement'])
    expect(capturer.commandsLog[0]?.screenshot).toBe('SHOT')
  })

  it.each(['quit', 'close'])(
    'takes the last picture before %s',
    async (end) => {
      const { driver, capturer, reached, answer } = await liveDriver()
      await runCommand(capturer, 'click')
      const ending = driver.execute(named(end))
      await tick()
      expect(reached).toEqual(['bidi shot'])
      answer()
      await ending
      expect(reached).toEqual(['bidi shot', end])
    }
  )

  // Regression: a read overtook a click the test had not awaited, and read the page before it.
  it('sends commands in the order the test gave them, awaited or not', async () => {
    const { driver, reached } = await liveDriver()
    await Promise.all([
      driver.execute(named('clickElement')),
      driver.execute(named('getElementText')),
      driver.execute(named('sendKeysToElement')),
      driver.execute(named('getTitle'))
    ])
    expect(reached).toEqual([
      'clickElement',
      'getElementText',
      'sendKeysToElement',
      'getTitle'
    ])
  })

  it('sends the next command when the one before it fails', async () => {
    const { driver, reached } = await liveDriver()
    const click = driver.execute(
      named('clickElement', { id: Promise.reject(new Error('no element')) })
    )
    await Promise.all([click, driver.execute(named('getTitle'))])
    expect(reached).toEqual(['clickElement', 'getTitle'])
  })

  it('drops the shot of a find that was still running when the click on it was called', async () => {
    const { driver, capturer, reached } = await liveDriver()
    let found!: () => void
    const element = new Promise<void>((resolve) => (found = resolve))
    void element.then(() => runCommand(capturer, 'findElement'))
    const click = driver.execute(named('clickElement', { id: element }))
    found()
    await click
    expect(reached.at(-1)).toBe('clickElement')
  })

  it("never holds the plugin's own calls, which a shot itself makes", async () => {
    const { driver, capturer, reached } = await liveDriver()
    void runCommand(capturer, 'getText')
    await asCapture(() => driver.execute(named('executeScript')))
    expect(reached).toContain('executeScript')
  })

  it.each([
    ['an Appium session', { ...CHROME, platformName: 'Android' }],
    [
      'a Chrome that never answers BiDi for popups',
      { ...CHROME, browserVersion: '156.0.0.0' }
    ]
  ])('is the classic one on %s', async (_what, capabilities) => {
    const { capturer } = await liveDriver(capabilities)
    expect(await capturer.takeScreenshot('getText')).toBe('CLASSIC')
  })

  it('is given up when a dialog opens, so accepting it is not held', async () => {
    const { driver, capturer, reached, dialog } = await liveDriver()
    await runCommand(capturer, 'get')
    await tick()
    dialog('Opened')
    await driver.execute(named('acceptAlert'))
    expect(reached).toEqual(['bidi shot', 'acceptAlert'])
    expect(await capturer.takeScreenshot('getAlertText')).toBeNull()
  })
})
