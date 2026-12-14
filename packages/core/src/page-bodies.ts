import {
  keepsPageBody,
  navigationIdOf,
  PAGE_BODY_MAX_BYTES,
  PAGE_BODY_TIMEOUT_MS,
  type NetworkRequest
} from '@wdio/devtools-shared'

import type { CaptureCallLog } from './capture-call-guard.js'
import { errorMessage } from './error.js'
import { hopRowId } from './network-row-id.js'
import { withTimeout } from './with-timeout.js'

/** BiDi `network.BytesValue`. */
export interface BytesValue {
  type: 'string' | 'base64'
  value: string
}

/** BiDi `network.addDataCollector` parameters, as page bodies use them. */
export interface AddDataCollectorParams {
  dataTypes: ['response']
  maxEncodedDataSize: number
}

/** BiDi `network.getData` parameters, as page bodies use them. */
export interface GetDataParams {
  dataType: 'response'
  collector: string
  request: string
  disown: true
}

/** The two BiDi commands that keep a page's body, from whichever client the framework drives. */
export interface PageBodyCommands {
  addDataCollector(params: AddDataCollectorParams): Promise<string | undefined>
  getData(params: GetDataParams): Promise<BytesValue | undefined>
}

/** A kept body as text; a browser may send it base64-encoded. */
export function bytesText(bytes: BytesValue | undefined): string | undefined {
  if (typeof bytes?.value !== 'string') {
    return undefined
  }
  return bytes.type === 'base64'
    ? Buffer.from(bytes.value, 'base64').toString('utf8')
    : bytes.value
}

/** Reads each page load's HTML over a BiDi data collector, since BiDi's network events never carry a body. */
export class PageBodies {
  #commands?: PageBodyCommands
  #collector?: string
  #log: CaptureCallLog = () => {}
  #warned = false

  /** Registers this session's collector, dropping any earlier session's; false when the browser offers none. */
  async start(
    commands: PageBodyCommands | undefined,
    log: CaptureCallLog
  ): Promise<boolean> {
    this.#log = log
    this.#commands = undefined
    this.#collector = undefined
    this.#warned = false
    if (!commands) {
      return false
    }
    const collector = await commands
      .addDataCollector({
        dataTypes: ['response'],
        maxEncodedDataSize: PAGE_BODY_MAX_BYTES
      })
      .catch((err) => {
        log(
          'info',
          `page bodies: the browser keeps no response data (${errorMessage(err)}); page loads are listed without their HTML`
        )
        return undefined
      })
    if (!collector) {
      return false
    }
    this.#commands = commands
    this.#collector = collector
    return true
  }

  /** Lists a page load's row again with its HTML, onto the row as `current` gives it then, so a later change is kept. */
  attach(
    event: unknown,
    request: string,
    current: () => NetworkRequest | undefined,
    relist: (row: NetworkRequest) => void
  ): void {
    const row = current()
    const navigation = (event as { navigation?: unknown } | undefined)
      ?.navigation
    if (!this.#collector || !row || !keepsPageBody(navigation, row)) {
      return
    }
    void this.#bodyOf(request).then((body) => {
      const latest = current()
      if (body !== undefined && latest) {
        relist({
          ...latest,
          responseBody: body,
          navigation: navigationIdOf(navigation)
        })
      }
    })
  }

  /** {@link attach} for rows kept by `networkRowId`, as core's BiDi handlers keep them. */
  attachToRows(
    event: unknown,
    rows: Map<string, NetworkRequest>,
    replace: (id: string, row: NetworkRequest) => void
  ): void {
    const shape = event as
      { request?: { request?: string }; id?: string } | undefined
    const request = String(shape?.request?.request ?? shape?.id ?? '')
    const rowId = hopRowId(event)
    if (!rowId) {
      return
    }
    this.attach(
      event,
      request,
      () => rows.get(rowId),
      (row) => {
        // The tracked row keeps no HTML: the capturer holds it, and frees it with the test's rows.
        const { responseBody: _html, ...tracked } = row
        rows.set(row.id, tracked)
        replace(row.id, row)
      }
    )
  }

  async #bodyOf(request: string): Promise<string | undefined> {
    const commands = this.#commands
    const collector = this.#collector
    if (!commands || !collector) {
      return undefined
    }
    try {
      const bytes = await withTimeout(
        commands.getData({
          dataType: 'response',
          collector,
          request,
          disown: true
        }),
        PAGE_BODY_TIMEOUT_MS,
        undefined,
        () =>
          this.#warnOnce(
            `the browser did not answer within ${PAGE_BODY_TIMEOUT_MS} ms`
          )
      )
      return bytesText(bytes)
    } catch (err) {
      this.#warnOnce(errorMessage(err))
      return undefined
    }
  }

  // Once: a page with no body to give (a 204, a body over the cap) fails the same way every time.
  #warnOnce(reason: string): void {
    if (!this.#warned) {
      this.#warned = true
      this.#log(
        'info',
        `page bodies: a page load's HTML could not be read (${reason})`
      )
    }
  }
}
