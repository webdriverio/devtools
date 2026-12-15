import type { NetworkRequest } from '@wdio/devtools-shared'
import { describe, expect, it } from 'vitest'

import type { BidiHandlerSinks } from '../src/bidi.js'
import { handleBidiRequestSent } from '../src/bidi-network-events.js'

describe('handleBidiRequestSent', () => {
  it("keeps the request's destination, which tells a fetch or XHR ('') from a page's resources", () => {
    const rows: NetworkRequest[] = []
    const sinks: BidiHandlerSinks = {
      pushConsoleLog: () => {},
      pushNetworkRequest: (row) => rows.push(row),
      replaceNetworkRequest: () => {}
    }
    const pending = new Map<string, NetworkRequest>()
    const sent = (
      request: string,
      destination?: unknown,
      initiatorType?: unknown
    ) =>
      handleBidiRequestSent(
        {
          request: {
            request,
            url: `https://a.test/${request}`,
            destination,
            initiatorType
          },
          timestamp: 1
        },
        pending,
        sinks,
        () => {}
      )
    sent('call', '')
    sent('script', 'script')
    sent('old')
    sent('odd', 7)
    // Chrome reports a font a stylesheet loads as '', as for a fetch or XHR.
    sent('font', '', 'css')
    expect(rows.map((row) => row.destination)).toEqual([
      '',
      'script',
      undefined,
      undefined,
      'font'
    ])
  })
})
