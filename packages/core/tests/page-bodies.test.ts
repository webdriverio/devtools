import { describe, expect, it, vi } from 'vitest'
import {
  PAGE_BODY_MAX_BYTES,
  PAGE_BODY_TIMEOUT_MS,
  type NetworkRequest
} from '@wdio/devtools-shared'

import {
  bytesText,
  PageBodies,
  type PageBodyCommands
} from '../src/page-bodies.js'

const row: NetworkRequest = {
  id: 'R1',
  url: 'https://site.test/login',
  method: 'GET',
  type: 'document',
  status: 200,
  responseHeaders: { 'content-type': 'text/html; charset=utf-8' },
  timestamp: 1,
  startTime: 1,
  wallTime: 1
}
const pageLoad = { navigation: 'nav-1', request: { request: 'R1' } }

function commands(body = '<h1>Login</h1>') {
  return {
    addDataCollector: vi.fn(async () => 'collector-1' as string | undefined),
    getData: vi.fn(async () => ({ type: 'string' as const, value: body }))
  } satisfies PageBodyCommands
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('bytesText', () => {
  it('reads a body sent as text or base64', () => {
    expect(bytesText({ type: 'string', value: '<p>é</p>' })).toBe('<p>é</p>')
    expect(
      bytesText({
        type: 'base64',
        value: Buffer.from('<p>é</p>').toString('base64')
      })
    ).toBe('<p>é</p>')
    expect(bytesText(undefined)).toBeUndefined()
  })
})

describe('PageBodies', () => {
  it('registers one response collector, capped per body', async () => {
    const cmds = commands()
    expect(await new PageBodies().start(cmds, () => {})).toBe(true)
    expect(cmds.addDataCollector).toHaveBeenCalledWith({
      dataTypes: ['response'],
      maxEncodedDataSize: PAGE_BODY_MAX_BYTES
    })
  })

  it("lists a page load's row again with its HTML, read once and released", async () => {
    const cmds = commands()
    const bodies = new PageBodies()
    await bodies.start(cmds, () => {})
    const relist = vi.fn()
    bodies.attach(pageLoad, 'R1', () => row, relist)
    await settle()
    expect(cmds.getData).toHaveBeenCalledWith({
      dataType: 'response',
      collector: 'collector-1',
      request: 'R1',
      disown: true
    })
    expect(relist).toHaveBeenCalledWith({
      ...row,
      responseBody: '<h1>Login</h1>',
      navigation: 'nav-1'
    })
  })

  it('keeps a change made to the row while its body was read', async () => {
    const bodies = new PageBodies()
    await bodies.start(commands(), () => {})
    let current = row
    const relist = vi.fn()
    bodies.attach(pageLoad, 'R1', () => current, relist)
    current = { ...row, size: 42 }
    await settle()
    expect(relist).toHaveBeenCalledWith(
      expect.objectContaining({ size: 42, responseBody: '<h1>Login</h1>' })
    )
  })

  it('reads nothing for a subresource, a redirect, or before a collector exists', async () => {
    const cmds = commands()
    const idle = new PageBodies()
    idle.attach(pageLoad, 'R1', () => row, vi.fn())
    const bodies = new PageBodies()
    await bodies.start(cmds, () => {})
    bodies.attach({ navigation: null }, 'R1', () => row, vi.fn())
    bodies.attach(
      pageLoad,
      'R1',
      () => ({ ...row, status: 302, responseHeaders: { location: '/a' } }),
      vi.fn()
    )
    await settle()
    expect(cmds.getData).not.toHaveBeenCalled()
  })

  it("drops an earlier session's collector when the next session offers none", async () => {
    const cmds = commands()
    const bodies = new PageBodies()
    await bodies.start(cmds, () => {})
    expect(await bodies.start(undefined, () => {})).toBe(false)
    bodies.attach(pageLoad, 'R1', () => row, vi.fn())
    await settle()
    expect(cmds.getData).not.toHaveBeenCalled()
  })

  it('stays off on a browser without data collectors, saying so once', async () => {
    const logs: string[] = []
    const cmds = commands()
    cmds.addDataCollector.mockRejectedValueOnce(new Error('unknown command'))
    const bodies = new PageBodies()
    expect(await bodies.start(cmds, (_, m) => logs.push(m))).toBe(false)
    expect(await bodies.start(undefined, () => {})).toBe(false)
    bodies.attach(pageLoad, 'R1', () => row, vi.fn())
    await settle()
    expect(cmds.getData).not.toHaveBeenCalled()
    expect(logs).toEqual([
      expect.stringMatching(/keeps no response data \(unknown command\)/)
    ])
  })

  it('leaves the row as it was when its body cannot be read, and says so once', async () => {
    const logs: string[] = []
    const cmds = commands()
    cmds.getData.mockRejectedValue(new Error('no such network data'))
    const bodies = new PageBodies()
    await bodies.start(cmds, (_, m) => logs.push(m))
    const relist = vi.fn()
    bodies.attach(pageLoad, 'R1', () => row, relist)
    bodies.attach(pageLoad, 'R2', () => row, relist)
    await settle()
    expect(relist).not.toHaveBeenCalled()
    expect(logs).toHaveLength(1)
  })

  it('says once that a body read timed out', async () => {
    vi.useFakeTimers()
    try {
      const logs: string[] = []
      const cmds = commands()
      cmds.getData.mockReturnValue(new Promise(() => {}))
      const bodies = new PageBodies()
      await bodies.start(cmds, (_, m) => logs.push(m))
      const relist = vi.fn()
      bodies.attach(pageLoad, 'R1', () => row, relist)
      bodies.attach(pageLoad, 'R2', () => row, relist)
      await vi.advanceTimersByTimeAsync(PAGE_BODY_TIMEOUT_MS)
      expect(relist).not.toHaveBeenCalled()
      expect(logs).toEqual([
        `page bodies: a page load's HTML could not be read (the browser did not answer within ${PAGE_BODY_TIMEOUT_MS} ms)`
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('finds a redirect hop by its row id in core-kept rows, and leaves its HTML out of them', async () => {
    const cmds = commands()
    const bodies = new PageBodies()
    await bodies.start(cmds, () => {})
    const hop = { ...row, id: 'R1#1', url: 'https://site.test/secure' }
    const rows = new Map([[hop.id, hop]])
    const replace = vi.fn()
    bodies.attachToRows({ ...pageLoad, redirectCount: 1 }, rows, replace)
    await settle()
    expect(cmds.getData).toHaveBeenCalledWith(
      expect.objectContaining({ request: 'R1' })
    )
    expect(rows.get('R1#1')).toMatchObject({ navigation: 'nav-1' })
    expect(rows.get('R1#1')?.responseBody).toBeUndefined()
    expect(replace).toHaveBeenCalledWith(
      'R1#1',
      expect.objectContaining({ responseBody: '<h1>Login</h1>' })
    )
  })
})
