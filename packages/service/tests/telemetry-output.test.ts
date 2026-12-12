import { describe, expect, it, vi } from 'vitest'
import DevToolsHookService from '../src/index.js'

vi.mock('ws')
vi.mock('../src/screencast-lifecycle.js', () => ({
  ScreencastLifecycle: vi.fn(function () {
    return {
      start: vi.fn().mockResolvedValue(undefined),
      markStart: vi.fn()
    }
  })
}))

const browser = {
  isBidi: false,
  sessionId: 's1',
  options: {},
  capabilities: { browserName: 'chrome' },
  execute: vi.fn().mockResolvedValue(undefined),
  on: vi.fn(),
  emit: vi.fn(),
  addCommand: vi.fn()
} as unknown as WebdriverIO.Browser

describe('service console and stdout capture per mode', () => {
  it('leaves console and stdout unpatched in telemetry mode', () => {
    const write = process.stdout.write
    const log = console.log
    new DevToolsHookService({ mode: 'telemetry' })
    expect([process.stdout.write, console.log]).toEqual([write, log])
  })

  it('patches them in trace mode once the session opens, which reads them into the trace', async () => {
    const write = process.stdout.write
    const log = console.log
    const service = new DevToolsHookService({ mode: 'trace' })
    const patchedBeforeSession =
      process.stdout.write !== write || console.log !== log
    await service.before({} as never, [], browser)
    const patched = process.stdout.write !== write && console.log !== log
    process.stdout.write = write
    console.log = log
    expect(patchedBeforeSession).toBe(false)
    expect(patched).toBe(true)
  })
})
