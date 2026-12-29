import { describe, expect, it, vi } from 'vitest'
import { MAX_BODY_BYTES, MAX_LIST_TEXT_CHARS } from '../src/constants.js'
import { traceErrors } from '../src/errors.js'
import { traceNetwork } from '../src/network.js'
import { traceNetworkRequest } from '../src/network-request.js'
import { traceStateOf } from '../src/open-trace.js'
import {
  STORED_BODY,
  openBusyTrace,
  openChromeTrace,
  openHeavyRequestTrace,
  openOneRequestTrace,
  openResourceTimingTrace,
  openUnfinishedTrace
} from './console-network-traces.js'
import { allPages, fixtures, openFixture } from './traces.js'

/** The origin most of a fixture's request URLs share: the site its test drove. */
function commonestOrigin(urls: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const url of urls) {
    const { origin } = new URL(url)
    counts.set(origin, (counts.get(origin) ?? 0) + 1)
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0]
}

/** A listed URL with its origin back: rows on the main origin are listed without it. */
function fullUrl(url: string, origin: string | undefined): string {
  return url.startsWith('/') && origin ? `${origin}${url}` : url
}

function nonZero(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0))
}

describe('traceNetwork over every adapter fixture', () => {
  it.each(fixtures)(
    'lists every request of $zipName without headers, its origin stated once',
    async ({ zipName, manifest }) => {
      // Unredacted: a recorded cookie value can sit in a URL, and these rows are matched against the manifest's raw URLs.
      const page = traceNetwork(await openFixture(zipName, { redact: false }))
      const { count, urls, inFlight, failedInTransport, failedByStatus } =
        manifest.networkRequests
      expect(page.total).toBe(count)
      expect(page.nextCursor).toBeUndefined()
      expect(page.origin).toBe(commonestOrigin(urls))
      // The manifest lists distinct URLs; a URL can carry several rows, so count the rows each list names.
      const rowsOf = (list: string[]) =>
        page.items.filter((row) => list.includes(fullUrl(row.url, page.origin)))
          .length
      const pending = rowsOf(inFlight)
      const failed = rowsOf([...failedInTransport, ...failedByStatus])
      expect(page.byStatus).toEqual(
        nonZero({ ok: count - pending - failed, pending, error: failed })
      )
      expect(
        [
          ...new Set(page.items.map((row) => fullUrl(row.url, page.origin)))
        ].sort()
      ).toEqual([...manifest.networkRequests.urls].sort())
      for (const row of page.items) {
        expect(Object.keys(row)).not.toContain('requestHeaders')
      }
    }
  )

  it.each(fixtures)(
    'returns the headers of a $zipName request, and a body only when asked',
    async ({ zipName, manifest }) => {
      const handle = await openFixture(zipName)
      const detail = await traceNetworkRequest(handle, '0')
      expect(manifest.networkRequests.urls).toContain(detail.url)
      expect(Object.keys(detail.requestHeaders ?? {}).length).toBeGreaterThan(0)
      expect(detail).not.toHaveProperty('body')
      expect(detail).not.toHaveProperty('bodyUnavailable')
      const asked = await traceNetworkRequest(handle, '0', { body: true })
      // Writers since page bodies store a document's HTML; older ones stored none.
      expect(
        asked.body
          ? asked.body.length > 0
          : asked.bodyUnavailable ===
              'The trace stored no body for this request'
      ).toBe(true)
    }
  )
})

describe('traceNetwork on a Resource Timing trace', () => {
  it('reports a request with no status as unknown, never as an error', async () => {
    const page = traceNetwork(await openResourceTimingTrace())
    expect(page.items.map((row) => row.statusKind)).toEqual([
      'unknown',
      'unknown',
      'unknown'
    ])
    expect(page.byStatus).toEqual({ unknown: 3 })
    expect(page.items[0]).toEqual({
      id: '0',
      startMs: 150,
      durationMs: 50,
      statusKind: 'unknown',
      type: 'document',
      source: 'resource-timing',
      url: '/login'
    })
  })

  it('lists no Resource Timing row among the failures', async () => {
    const failed = traceNetwork(await openResourceTimingTrace(), {
      status: ['error']
    })
    expect(failed.items).toEqual([])
    expect(failed.total).toBe(0)
  })

  it('says what the capture could not see', async () => {
    const detail = await traceNetworkRequest(
      await openResourceTimingTrace(),
      '2',
      {
        body: true
      }
    )
    expect(detail.statusKind).toBe('unknown')
    expect(detail.note).toBe(
      'Resource Timing: this browser exposes no status, headers or body for the request'
    )
    expect(detail).not.toHaveProperty('requestHeaders')
    expect(detail).not.toHaveProperty('responseHeaders')
    expect(detail).not.toHaveProperty('method')
  })
})

describe('traceNetwork', () => {
  it('filters by status kind and keeps the failure reason', async () => {
    const page = traceNetwork(await openChromeTrace(), {
      status: ['error']
    })
    expect(
      page.items.map(({ status, statusText }) => ({ status, statusText }))
    ).toEqual([
      { status: 500, statusText: 'Internal Server Error' },
      { status: 0, statusText: 'net::ERR_CONNECTION_REFUSED' }
    ])
    expect(page.byStatus).toEqual({ ok: 3, error: 2 })
  })

  it('filters by a case-insensitive URL substring', async () => {
    const page = traceNetwork(await openChromeTrace(), { url: '/API/' })
    expect(page.items.map((row) => row.url)).toEqual([
      '/api/user?id=7',
      '/api/items',
      '/api/slow'
    ])
  })

  it('keeps the requests that overlap the time around an action', async () => {
    const page = traceNetwork(await openChromeTrace(), {
      action: 'call@3',
      windowMs: 100
    })
    expect(page.items.map((row) => row.url)).toEqual([
      '/api/slow',
      expect.stringMatching(/^https:\/\/analytics\.example\.com\//)
    ])
    expect(page.items[0]!.startMs).toBeLessThan(8900)
  })

  it('keeps a request still in flight in the window of a later action', async () => {
    const page = traceNetwork(await openUnfinishedTrace(), {
      action: 'call@3',
      windowMs: 100
    })
    expect(page.items.map((row) => [row.url, row.statusKind])).toEqual([
      ['/api/hang', 'pending']
    ])
  })

  it("gives the browser's reason for a request it cancelled after a 200", async () => {
    const handle = await openUnfinishedTrace()
    const row = traceNetwork(handle).items.find(
      (item) => item.url === '/api/cancelled'
    )
    expect(row).toMatchObject({
      status: 200,
      statusKind: 'error',
      statusText: 'net::ERR_ABORTED'
    })
    const detail = await traceNetworkRequest(handle, row!.id)
    expect(detail.statusText).toBe('net::ERR_ABORTED')
  })

  it('lists the cancelled request among the errors with its reason, and not the one in flight', async () => {
    const handle = await openUnfinishedTrace()
    const requests = traceErrors(handle).items.filter(
      (error) => error.kind === 'request'
    )
    expect(requests.map(({ url, message }) => [url, message])).toEqual([
      [
        expect.stringContaining('/api/cancelled'),
        'HTTP 200 OK, then net::ERR_ABORTED'
      ]
    ])
    const listed = await traceNetworkRequest(handle, requests[0]!.requestId!)
    expect(listed.url).toContain('/api/cancelled')
  })

  it('reads an empty status list as no filter', async () => {
    const handle = await openChromeTrace()
    expect(traceNetwork(handle, { status: [] }).total).toBe(
      traceNetwork(handle).total
    )
  })

  it('keeps another origin and cuts a long URL, saying how long it was', async () => {
    const page = traceNetwork(await openChromeTrace(), {
      url: 'analytics'
    })
    const row = page.items[0]!
    expect(row.url).toMatch(
      /^https:\/\/analytics\.example\.com\/collect\?q+… \(cut, 438 chars\)$/
    )
    expect(row.url).toHaveLength(MAX_LIST_TEXT_CHARS)
  })

  it.each([1_000, 1_200, 5_000])(
    'holds every page within %s characters to the end of the listing',
    async (maxChars) => {
      const handle = await openBusyTrace()
      const pages = allPages((cursor) =>
        traceNetwork(handle, { maxChars, cursor })
      )
      expect(pages.length).toBeGreaterThan(1)
      for (const page of pages) {
        expect(JSON.stringify(page).length).toBeLessThanOrEqual(maxChars)
      }
      expect(pages.flatMap((page) => page.items)).toHaveLength(40)
    }
  )

  it('refuses a cursor from a listing with other filters, and shares one between equal filters', async () => {
    const handle = await openBusyTrace()
    const first = traceNetwork(handle, {
      status: ['ok', 'error'],
      maxChars: 2_000
    })
    expect(first.nextCursor).toBeDefined()
    expect(
      traceNetwork(handle, {
        status: ['error', 'ok'],
        maxChars: 2_000,
        cursor: first.nextCursor
      }).items.length
    ).toBeGreaterThan(0)
    expect(() =>
      traceNetwork(handle, {
        status: ['ok'],
        maxChars: 2_000,
        cursor: first.nextCursor
      })
    ).toThrow(/belongs to a different listing/)
  })

  it('reads a redirect, a 1xx and a request with no status apart', async () => {
    const handle = await openChromeTrace()
    const [first, second, third] =
      traceStateOf(handle).data.trace.networkRequests
    first!.status = 301
    second!.status = 101
    delete third!.status
    const kinds = traceNetwork(handle)
      .items.slice(0, 3)
      .map((row) => row.statusKind)
    expect(kinds).toEqual(['redirect', 'pending', 'pending'])
    expect(traceNetwork(handle).items[2]).not.toHaveProperty('status')
  })

  it('reports no reason for a request that succeeded', async () => {
    const page = traceNetwork(await openChromeTrace(), { status: ['ok'] })
    for (const row of page.items) {
      expect(row).not.toHaveProperty('statusText')
    }
  })
})

describe('traceNetworkRequest', () => {
  it('cuts a long header value, saying how long it was', async () => {
    const detail = await traceNetworkRequest(
      await openChromeTrace({ redact: false }),
      '0'
    )
    const cookie = detail.requestHeaders?.cookie
    expect(cookie).toHaveLength(2000)
    expect(cookie?.endsWith('… (cut, 3008 chars)')).toBe(true)
    expect(detail.requestHeaders?.accept).toBe('text/html')
    expect(detail.mimeType).toBe('text/html')
  })

  it('returns a body the HAR inlined', async () => {
    const detail = await traceNetworkRequest(await openChromeTrace(), '1', {
      body: true
    })
    expect(detail.body).toBe('{"error":"user not found"}')
  })

  it('reads a stored body from the zip only when asked', async () => {
    const handle = await openChromeTrace()
    const read = vi.spyOn(traceStateOf(handle).archive, 'read')
    await traceNetworkRequest(handle, '2')
    expect(read).not.toHaveBeenCalled()
    const detail = await traceNetworkRequest(handle, '2', {
      body: true,
      maxBodyChars: 50
    })
    expect(read).toHaveBeenCalledTimes(1)
    const note = `… (cut, ${STORED_BODY.length} chars)`
    expect(detail.body).toBe(`${STORED_BODY.slice(0, 50 - note.length)}${note}`)
  })

  it('reports a stored body over the read limit by size without inflating it', async () => {
    const handle = await openChromeTrace()
    const { archive } = traceStateOf(handle)
    vi.spyOn(archive, 'sizeOf').mockReturnValue(MAX_BODY_BYTES + 1)
    const read = vi.spyOn(archive, 'read')
    const detail = await traceNetworkRequest(handle, '2', { body: true })
    expect(read).not.toHaveBeenCalled()
    expect(detail.bodyUnavailable).toBe(
      `The stored body is ${MAX_BODY_BYTES + 1} bytes, over the ${MAX_BODY_BYTES}-byte read limit`
    )
  })

  it('reports a stored body whose size the zip does not declare, without reading it', async () => {
    const handle = await openChromeTrace()
    const { archive } = traceStateOf(handle)
    vi.spyOn(archive, 'sizeOf').mockReturnValue(undefined)
    const read = vi.spyOn(archive, 'read')
    const detail = await traceNetworkRequest(handle, '2', { body: true })
    expect(read).not.toHaveBeenCalled()
    expect(detail.bodyUnavailable).toBe(
      'The zip declares no size for the stored body'
    )
  })

  it('reports a stored body that cannot be read, keeping the rest of the request', async () => {
    const handle = await openChromeTrace()
    vi.spyOn(traceStateOf(handle).archive, 'read').mockRejectedValue(
      new Error('invalid deflate data')
    )
    const detail = await traceNetworkRequest(handle, '2', { body: true })
    expect(detail.bodyUnavailable).toBe(
      'The stored body could not be read: invalid deflate data'
    )
    expect(detail.statusKind).toBe('ok')
  })

  it('names maxBodyChars when it is not a positive integer', async () => {
    await expect(
      traceNetworkRequest(await openChromeTrace(), '1', { maxBodyChars: 1.5 })
    ).rejects.toThrow('maxBodyChars must be a positive integer, got 1.5')
  })

  it.each([1_000, 1_500, 5_000, 20_000])(
    'holds the whole request within %s characters, headers before the body',
    async (maxChars) => {
      const handle = await openHeavyRequestTrace()
      const detail = await traceNetworkRequest(handle, '0', {
        body: true,
        maxChars
      })
      expect(JSON.stringify(detail).length).toBeLessThanOrEqual(maxChars)
      expect(detail.omittedHeaders).toBeGreaterThan(0)
      expect(detail.body?.startsWith('{"rows":"bbb')).toBe(true)
    }
  )

  it('gives the body no more than maxBodyChars, whatever the budget leaves', async () => {
    const detail = await traceNetworkRequest(
      await openHeavyRequestTrace(),
      '0',
      { body: true, maxChars: 200_000, maxBodyChars: 1_000 }
    )
    expect(detail.omittedHeaders).toBeUndefined()
    expect(detail.body).toHaveLength(1_000)
  })

  it('keeps a captured size of 0', async () => {
    const detail = await traceNetworkRequest(await openChromeTrace(), '3')
    expect(detail.size).toBe(0)
  })

  it('refuses a budget below the smallest a query accepts', async () => {
    const handle = await openChromeTrace()
    expect(() => traceNetwork(handle, { maxChars: 999 })).toThrow(
      'maxChars must be at least 1000'
    )
    await expect(
      traceNetworkRequest(handle, '0', { maxChars: 999 })
    ).rejects.toThrow('maxChars must be at least 1000')
  })

  it('refuses a request the trace does not hold', async () => {
    await expect(
      traceNetworkRequest(await openChromeTrace(), '99')
    ).rejects.toThrow('The trace has no request "99"')
  })
})

describe('traceNetworkRequest within its budget on awkward input', () => {
  it('cuts a body that escapes to twice its length, rather than overrunning maxChars', async () => {
    const handle = await openOneRequestTrace(
      { 'x-test': 'v'.repeat(1_500) },
      '\n'.repeat(2_000)
    )
    const detail = await traceNetworkRequest(handle, '0', {
      body: true,
      maxChars: 1_000
    })
    expect(JSON.stringify(detail).length).toBeLessThanOrEqual(1_000)
    expect(detail.body ?? detail.bodyUnavailable).toBeDefined()
  })

  it('counts a header whose cut name collides with an earlier one as left out', async () => {
    const stem = 'x'.repeat(300)
    const handle = await openOneRequestTrace(
      { [`${stem}a`]: 'first', [`${stem}b`]: 'second' },
      'ok'
    )
    const detail = await traceNetworkRequest(handle, '0')
    expect(Object.keys(detail.requestHeaders ?? {})).toHaveLength(1)
    expect(detail.omittedHeaders).toBe(1)
  })
})
