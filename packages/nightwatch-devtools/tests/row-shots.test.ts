import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DevToolsCore from '@wdio/devtools-core'

const webdriverGet = vi.hoisted(() => vi.fn())
vi.mock('@wdio/devtools-core', async (importOriginal) => ({
  ...(await importOriginal<typeof DevToolsCore>()),
  webdriverGet
}))

import { startRowShots } from '../src/row-shots.js'
import { SessionCapturer } from '../src/session.js'
import type { NightwatchBrowser } from '../src/types.js'

const { cache } = createRequire(import.meta.url)
const HTTP = '/app/node_modules/nightwatch/lib/http/request.js'
const reached: string[] = []

/** Nightwatch's HTTP client as far as the wait uses it: the options and body it was built with, and `send`. */
class HttpRequest extends EventEmitter {
  constructor(
    readonly reqOptions: { method: string; path: string },
    readonly data = ''
  ) {
    super()
  }
  send(): this {
    if (this.reqOptions.path.includes(' ')) {
      throw new Error('unescaped characters')
    }
    reached.push(`${this.reqOptions.method} ${this.reqOptions.path}`)
    return this
  }
}

const session = (path: string) => `/session/s1/${path}`
const post = (path: string, data?: string) =>
  new HttpRequest({ method: 'POST', path: session(path) }, data).send()

let answer: () => void

function liveBrowser(capabilities: object = {}) {
  const bidi = {
    subscribe: vi.fn(),
    socket: { on: vi.fn() },
    send: ({ method }: { method: string }) =>
      method === 'browsingContext.captureScreenshot'
        ? new Promise((resolve) => {
            answer = () => resolve({ result: { data: 'SHOT' } })
          })
        : Promise.resolve({ result: {} })
  }
  return {
    sessionId: 's1',
    capabilities: { browserName: 'chrome', ...capabilities },
    driver: { getBidi: async () => bidi },
    options: { webdriver: { host: 'localhost', port: 9515 } }
  } as unknown as NightwatchBrowser
}

const capturers: SessionCapturer[] = []

async function liveSession(browser: NightwatchBrowser) {
  const capturer = new SessionCapturer()
  capturers.push(capturer)
  capturer.rowShots = await startRowShots(browser)
  return capturer
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  reached.length = 0
  cache[HTTP] = { exports: HttpRequest } as unknown as NodeJS.Module
  webdriverGet.mockImplementation(async (_at, _id, path) =>
    path === 'window' ? 'window-1' : 'CLASSIC'
  )
})

afterEach(() => {
  delete cache[HTTP]
  capturers.splice(0).forEach((c) => c.cleanup())
})

describe('a live row screenshot', () => {
  it("lets reads run beside a page load's shot and holds what can change the page until it is taken", async () => {
    const browser = liveBrowser()
    const capturer = await liveSession(browser)
    const shot = capturer.takeRowScreenshot(browser, 'url')

    new HttpRequest({ method: 'GET', path: session('element/e/text') }).send()
    post('elements')
    post(
      'execute/sync',
      '{"script":"/* isDisplayed */return (x).apply(null, arguments)"}'
    )
    expect(reached).toHaveLength(3)

    post('element/e/click')
    post('execute/sync', '{"script":"document.body.remove()"}')
    new HttpRequest({ method: 'DELETE', path: '/session/s1' }).send()
    await tick()
    expect(reached).toHaveLength(3)

    answer()
    expect(await shot).toBe('SHOT')
    await tick()
    expect(reached.slice(3)).toEqual([
      'POST /session/s1/element/e/click',
      'POST /session/s1/execute/sync',
      'DELETE /session/s1'
    ])
  })

  // Regression: the throw went unhandled and the test's command never settled.
  it('reports a held request that cannot be sent, as one sent at once does', async () => {
    const browser = liveBrowser()
    const capturer = await liveSession(browser)
    const shot = capturer.takeRowScreenshot(browser, 'url')
    const request = new HttpRequest({
      method: 'DELETE',
      path: session('cookie/my cookie')
    })
    const failed = new Promise((resolve) => request.on('error', resolve))

    request.send()
    await tick()
    answer()
    await shot

    expect(await failed).toEqual(new Error('unescaped characters'))
  })

  it('never holds the next click for a quick command, and drops the picture it left no time for', async () => {
    const browser = liveBrowser()
    const capturer = await liveSession(browser)
    const shot = capturer.takeRowScreenshot(browser, 'click', 30)
    post('element/e/click')
    expect(reached).toEqual(['POST /session/s1/element/e/click'])
    await tick()
    answer()
    expect(await shot).toBeNull()
  })

  it('takes the last picture before the session ends', async () => {
    const browser = liveBrowser()
    const capturer = await liveSession(browser)
    const shot = capturer.takeRowScreenshot(browser, 'click', 30)
    new HttpRequest({ method: 'DELETE', path: '/session/s1' }).send()
    await tick()
    expect(reached).toEqual([])
    answer()
    expect(await shot).toBe('SHOT')
    await tick()
    expect(reached).toEqual(['DELETE /session/s1'])
  })

  it('is the classic one on an Appium session', async () => {
    const browser = liveBrowser({ platformName: 'Android' })
    const capturer = await liveSession(browser)
    expect(await capturer.takeRowScreenshot(browser, 'getText')).toBe('CLASSIC')
  })

  it("is the classic one where Nightwatch's HTTP client cannot be found, so nothing could be held", async () => {
    delete cache[HTTP]
    expect(await startRowShots(liveBrowser())).toBeUndefined()
  })
})
