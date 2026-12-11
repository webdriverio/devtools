import { blockedRequestOf, type InterceptTransport } from './network-replay.js'

/** selenium-webdriver's BiDi connection (`driver.getBidi()`), cast at this boundary: the module ships no types. */
interface SeleniumBidi {
  send(command: { method: string; params: unknown }): Promise<unknown>
  subscribe(events: string | string[]): Promise<unknown>
  socket: { on(event: 'message', listener: (raw: unknown) => void): void }
}

function isSeleniumBidi(value: unknown): value is SeleniumBidi {
  const bidi = value as Partial<SeleniumBidi> | undefined
  return (
    typeof bidi?.send === 'function' &&
    typeof bidi.subscribe === 'function' &&
    typeof bidi.socket?.on === 'function'
  )
}

// selenium-webdriver resolves an error reply rather than rejecting it, and older versions resolve the whole reply.
async function sendOrThrow(
  bidi: SeleniumBidi,
  method: string,
  params: unknown
): Promise<{ intercept?: string }> {
  const reply = (await bidi.send({ method, params })) as {
    type?: string
    error?: string
    message?: string
    result?: { intercept?: string }
    intercept?: string
  }
  if (reply?.type === 'error') {
    throw new Error(`${method}: ${reply.error} ${reply.message ?? ''}`.trim())
  }
  return reply?.result ?? reply ?? {}
}

/** The replay transport over a selenium-webdriver driver's BiDi connection, or undefined when it has none. */
export async function seleniumInterceptTransport(
  driver: unknown
): Promise<InterceptTransport | undefined> {
  const getBidi = (driver as { getBidi?: () => Promise<unknown> })?.getBidi
  if (typeof getBidi !== 'function') {
    return undefined
  }
  const bidi = await getBidi.call(driver)
  if (!isSeleniumBidi(bidi)) {
    return undefined
  }
  return {
    async addIntercept(params) {
      await bidi.subscribe('network.beforeRequestSent')
      const { intercept } = await sendOrThrow(
        bidi,
        'network.addIntercept',
        params
      )
      if (!intercept) {
        throw new Error('network.addIntercept answered without an intercept id')
      }
      return intercept
    },
    onBlockedRequest(listener) {
      bidi.socket.on('message', (raw) => {
        let frame: { method?: string; params?: unknown }
        try {
          frame = JSON.parse(String(raw))
        } catch {
          return
        }
        const blocked =
          frame.method === 'network.beforeRequestSent'
            ? blockedRequestOf(frame.params)
            : undefined
        if (blocked) {
          listener(blocked)
        }
      })
    },
    removeIntercept: (intercept) =>
      sendOrThrow(bidi, 'network.removeIntercept', { intercept }),
    provideResponse: (params) =>
      sendOrThrow(bidi, 'network.provideResponse', params),
    continueRequest: (request) =>
      sendOrThrow(bidi, 'network.continueRequest', { request })
  }
}
