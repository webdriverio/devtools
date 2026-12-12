import { describe, it, expect, vi } from 'vitest'
import type * as DevtoolsCore from '@wdio/devtools-core'

import DevToolsHookService from '../src/index.js'
import { SessionCapturer } from '../src/session.js'

vi.mock('ws')
vi.mock('../src/screencast-lifecycle.js', () => ({
  ScreencastLifecycle: vi.fn(function () {
    return {
      start: vi.fn().mockResolvedValue(undefined),
      markStart: vi.fn(),
      finalize: vi.fn().mockResolvedValue(undefined),
      filmstripFramesForExport: vi.fn(() => [])
    }
  })
}))
vi.mock('../src/intercepted-network.js', () => ({
  InterceptedNetwork: vi.fn(function () {
    return {
      start: vi.fn().mockResolvedValue(undefined),
      forward: vi.fn().mockResolvedValue(undefined)
    }
  })
}))
vi.mock('@wdio/devtools-core', async (importOriginal) => ({
  ...(await importOriginal<typeof DevtoolsCore>()),
  restoreBrowserFocus: vi.fn(),
  finalizeTraceExport: vi.fn().mockResolvedValue(undefined),
  stopNetworkReplay: vi.fn().mockResolvedValue(undefined)
}))

const makeBrowser = (sessionId: string) =>
  ({
    isBidi: false,
    sessionId,
    options: {},
    capabilities: { browserName: 'chrome' },
    requestedCapabilities: { browserName: 'chrome' },
    takeScreenshot: vi.fn().mockResolvedValue('SHOT'),
    execute: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    emit: vi.fn(),
    addCommand: vi.fn()
  }) as unknown as WebdriverIO.Browser

describe('multiremote console and stream capture', () => {
  it('captures no console or stdout output once the worker ends', async () => {
    const consoleLog = console.log
    const sent = vi.spyOn(SessionCapturer.prototype, 'sendUpstream')
    const instances: Record<string, WebdriverIO.Browser> = {
      a: makeBrowser('session-a'),
      b: makeBrowser('session-b')
    }
    const service = new DevToolsHookService({ mode: 'live' })
    await service.before(
      {
        a: { capabilities: { browserName: 'chrome' } },
        b: { capabilities: { browserName: 'chrome' } }
      } as never,
      [],
      {
        isMultiRemote: true,
        sessionId: '',
        instances: ['a', 'b'],
        getInstance: (name: string) => instances[name]
      } as never
    )
    await service.after()
    sent.mockClear()
    process.stdout.write('after the worker ended\n')

    expect(console.log).toBe(consoleLog)
    expect(sent).not.toHaveBeenCalledWith('consoleLogs', expect.anything())
  })
})
