import type {
  AddDataCollectorParams,
  BytesValue,
  GetDataParams,
  PageBodyCommands
} from './page-bodies.js'

/** One BiDi command over a client's connection, its result or a rejection carrying the browser's error. */
export type BidiSend = (
  method: string,
  params: unknown
) => Promise<Record<string, unknown>>

/** selenium-webdriver's BiDi connection (`driver.getBidi()`), cast at this boundary: the module ships no types. */
interface SeleniumBidi {
  send(command: { method: string; params: unknown }): Promise<unknown>
  subscribe(events: string | string[]): Promise<unknown>
  socket: {
    on(event: 'message', listener: (raw: unknown) => void): void
    readyState?: number
  }
}

function isSeleniumBidi(value: unknown): value is SeleniumBidi {
  const bidi = value as Partial<SeleniumBidi> | undefined
  return (
    typeof bidi?.send === 'function' &&
    typeof bidi.subscribe === 'function' &&
    typeof bidi.socket?.on === 'function'
  )
}

/** The driver's BiDi connection, undefined when it has none. Call it after the inspectors attach: racing `getBidi()`'s cache opens a second websocket. */
export async function seleniumBidi(
  driver: unknown
): Promise<SeleniumBidi | undefined> {
  const getBidi = (driver as { getBidi?: () => Promise<unknown> })?.getBidi
  if (typeof getBidi !== 'function') {
    return undefined
  }
  const bidi = await getBidi.call(driver)
  return isSeleniumBidi(bidi) ? bidi : undefined
}

/** `WebSocket.CLOSING`; only `CLOSED` is above it. */
const SOCKET_CLOSING = 2

/** Raw BiDi commands over the connection. A closed one is refused here: selenium drops the command and waits 30s for its answer. selenium resolves an error reply rather than rejecting it, and older versions resolve the whole reply, so both are unwrapped. */
export function bidiSender(
  bidi: Pick<SeleniumBidi, 'send'> & Partial<Pick<SeleniumBidi, 'socket'>>
): BidiSend {
  return async (method, params) => {
    if ((bidi.socket?.readyState ?? 0) >= SOCKET_CLOSING) {
      throw new Error(`${method}: the browser session has ended`)
    }
    const reply = (await bidi.send({ method, params })) as {
      type?: string
      error?: string
      message?: string
      result?: Record<string, unknown>
    } & Record<string, unknown>
    if (reply?.type === 'error' || typeof reply?.error === 'string') {
      throw new Error(`${method}: ${reply.error} ${reply.message ?? ''}`.trim())
    }
    return reply?.result ?? reply ?? {}
  }
}

/** {@link bidiSender} on a driver's connection, or undefined when it has none. */
export async function seleniumBidiSend(
  driver: unknown
): Promise<BidiSend | undefined> {
  const bidi = await seleniumBidi(driver)
  return bidi && bidiSender(bidi)
}

/** The page-body commands over any raw BiDi sender. */
export function pageBodyCommands(send: BidiSend): PageBodyCommands {
  return {
    async addDataCollector(params: AddDataCollectorParams) {
      const { collector } = await send('network.addDataCollector', params)
      return typeof collector === 'string' ? collector : undefined
    },
    async getData(params: GetDataParams) {
      const { bytes } = await send('network.getData', params)
      return bytes as BytesValue | undefined
    }
  }
}
