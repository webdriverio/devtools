import { describe, it, expect, vi } from 'vitest'
import { openPageCdpSession } from '../src/cdp-session.js'

const HANDSHAKE_MS = 1000

const driverWith = (getPuppeteer: unknown) =>
  ({ getPuppeteer }) as unknown as WebdriverIO.Browser

describe('openPageCdpSession', () => {
  it("returns the first page's CDP session", async () => {
    const cdp = { send: vi.fn(), on: vi.fn(), off: vi.fn() }
    const driver = driverWith(
      vi.fn().mockResolvedValue({
        pages: vi
          .fn()
          .mockResolvedValue([
            { createCDPSession: vi.fn().mockResolvedValue(cdp) }
          ])
      })
    )
    expect(await openPageCdpSession(driver, HANDSHAKE_MS)).toBe(cdp)
  })

  it('returns undefined when getPuppeteer rejects, as when puppeteer-core is not installed', async () => {
    const driver = driverWith(
      vi.fn().mockRejectedValue(new Error('Couldn\'t import "puppeteer-core"!'))
    )
    expect(await openPageCdpSession(driver, HANDSHAKE_MS)).toBeUndefined()
  })

  it('returns undefined when the browser has no page', async () => {
    const driver = driverWith(
      vi.fn().mockResolvedValue({ pages: vi.fn().mockResolvedValue([]) })
    )
    expect(await openPageCdpSession(driver, HANDSHAKE_MS)).toBeUndefined()
  })
})
