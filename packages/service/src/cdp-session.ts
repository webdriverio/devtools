import { withTimeout } from '@wdio/devtools-core'

export interface CdpSessionLike {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  on(event: string, handler: (event: never) => void | Promise<void>): void
  off(event: string, handler: (event: never) => void | Promise<void>): void
  detach?(): Promise<void>
}

interface PuppeteerPageLike {
  createCDPSession(): Promise<CdpSessionLike>
}

interface PuppeteerLike {
  pages(): Promise<PuppeteerPageLike[]>
}

/**
 * The first page's CDP session, or undefined when the driver has no Puppeteer
 * (puppeteer-core is an optional peer) or the handshake does not land in time.
 */
export async function openPageCdpSession(
  driver: WebdriverIO.Browser | undefined,
  timeoutMs: number
): Promise<CdpSessionLike | undefined> {
  try {
    // puppeteer-core is an optional peer whose types may be absent or differ by version, so narrow to the calls used.
    const raw = await withTimeout(
      Promise.resolve(driver?.getPuppeteer?.()),
      timeoutMs,
      undefined
    )
    if (!raw) {
      return undefined
    }
    const pages = await withTimeout(
      (raw as unknown as PuppeteerLike).pages(),
      timeoutMs,
      []
    )
    if (!pages.length) {
      return undefined
    }

    const sessionPromise = pages[0].createCDPSession()
    const session = await withTimeout<CdpSessionLike | undefined>(
      sessionPromise,
      timeoutMs,
      undefined
    )
    if (!session) {
      detachWhenItLands(sessionPromise)
      return undefined
    }
    return session
  } catch {
    return undefined
  }
}

/** A session that completes after the ceiling belongs to nobody — detach it
 *  when it lands so it cannot linger for the page's life. */
function detachWhenItLands(session: Promise<CdpSessionLike>): void {
  session.then((late) => late?.detach?.()).catch(() => undefined)
}
