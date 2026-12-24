import { statusKind, type NetworkRequest } from '@wdio/devtools-shared'

import { SELECT_REQUEST_EVENT } from '@/controller/constants.js'
import { networkRequestContext } from '@/controller/context.js'
import {
  contentType,
  formatBytes,
  formatTime,
  getFileName
} from '@/utils/network-helpers.js'
import { FAILED_STATUS_LABEL } from '@/utils/network-constants.js'
import '@components/workbench/network.js'
import type { DevtoolsNetwork } from '@components/workbench/network.js'
import {
  networkWindow,
  waterfallBar
} from '@components/workbench/network/waterfall.js'

import { mount, mountWithContext, settle } from '../../support/mount.js'
import { shadow, shadowAll, text, texts } from '../../support/queries.js'
import { loginNetwork, networkRequest } from './fixtures.js'

const PANEL = 'wdio-devtools-network'
const ROW = '.request-row'
const COLUMN_HEADERS = '.requests-header > div'
const NAME = '.req-name'
const METHOD = '.req-method'
const STATUS = '.req-status'
const TYPE = '.req-type'
const DURATION = '.req-dur'
const SIZE = '.req-size'
const TYPE_DOT = '.type-dot'
const BAR = '.wf-bar'
const DETAIL = '.request-detail'
const DETAIL_SECTION = '.request-detail .detail-section'
const ERROR_VALUE = '.request-detail .v.kind-error'
const TYPE_TAB = '.filter-tab'
const ACTIVE_TYPE_TAB = '.filter-tab.active'
const SEARCH = '.search-input'
const TOOLBAR = '.network-header'
const FILTER_EMPTY = '.filter-empty'
const PLACEHOLDER = 'wdio-devtools-placeholder'
const EMPTY_ICON = '.empty-state-icon'
const EMPTY_HEADING = '.empty-state-text'
const EMPTY_DETAIL = '.empty-state-detail'
const SKELETON = '.rows'

/** Glyph the panel hands its empty-state placeholder. */
const NETWORK_GLYPH = '🌐'

/** The panel's own "no value" glyph, distinct from the `-` `formatBytes`
 *  returns — an em dash, written out so the two can't be confused. */
const NO_VALUE = '—'

interface DetailSection {
  title: string
  keys: string[]
  values: string[]
}

// --- Derived expectations ---------------------------------------------------
// Each column's expected content is computed from the fixture through the same
// exported helper the panel calls, so a column wired to the wrong field (or to
// the wrong formatter) fails even though the literal list still reads right.
// The literals stay alongside as the pinned user-visible strings.

const expectedNames = (requests: NetworkRequest[]) =>
  requests.map((request) => getFileName(request.url))

const expectedTypes = (requests: NetworkRequest[]) => requests.map(contentType)

const expectedDurations = (requests: NetworkRequest[]) =>
  requests.map((request) =>
    typeof request.time === 'number' ? formatTime(request.time) : NO_VALUE
  )

const expectedSizes = (requests: NetworkRequest[]) =>
  requests.map((request) => formatBytes(request.size))

const expectedKindClasses = (requests: NetworkRequest[]) =>
  requests.map(
    (request) =>
      `kind-${statusKind(request.status, Boolean(request.error), request.source)}`
  )

/** A captured body as the detail panel re-indents it, then whitespace-collapsed
 *  the way `text()` collapses the rendered `<pre>`. */
const prettyJson = (body: string | undefined) =>
  JSON.stringify(JSON.parse(body ?? ''), null, 2).replace(/\s+/g, ' ')

/** Bar width per timed request, scaled against the set actually in view — the
 *  panel scales against the *filtered* list, which is what makes this derived
 *  form worth asserting. */
const rounded = (percent: number) => Math.round(percent * 100) / 100

const expectedBars = (inView: NetworkRequest[]) => {
  const range = networkWindow(inView)
  return inView
    .filter((request) => typeof request.time === 'number' && request.time > 0)
    .map((request) => {
      const { offset, width } = waterfallBar(request, range)
      return { left: rounded(offset), width: rounded(width) }
    })
}

/** A 204: an answered request that transferred nothing and took no measurable
 *  time. Not in `fixtures.ts` because every fixture request there carries a
 *  transferred body, and 0 is exactly the value these columns used to drop. */
const emptyBody = networkRequest({
  id: 'req-204',
  url: 'https://the-internet.herokuapp.com/api/session',
  method: 'DELETE',
  type: 'fetch',
  status: 204,
  statusText: 'No Content',
  time: 0,
  size: 0
})

async function mountNetwork(
  requests: NetworkRequest[]
): Promise<DevtoolsNetwork> {
  const panel = await mountWithContext<DevtoolsNetwork>(PANEL, [
    { context: networkRequestContext, value: requests }
  ])
  await settle(panel)
  return panel
}

const rows = (panel: DevtoolsNetwork) => shadowAll(panel, ROW)

const selectedRows = (panel: DevtoolsNetwork) =>
  rows(panel).filter((row) => row.classList.contains('selected'))

const kindClassOf = (el: Element) =>
  [...el.classList].find((name) => name.startsWith('kind-'))

const dotClassOf = (dot: Element) =>
  [...dot.classList].find((name) => name !== 'type-dot')

const attrOf = (el: Element | null, name: string) =>
  el?.getAttribute(name) ?? null

/** Bar width per row — `null` where the row drew no bar at all. */
const bars = (panel: DevtoolsNetwork) =>
  rows(panel).map((row) => {
    const bar = shadow<HTMLElement>(row, BAR)
    return bar
      ? {
          left: rounded(parseFloat(bar.style.left)),
          width: rounded(parseFloat(bar.style.width))
        }
      : null
  })

const detailSections = (panel: DevtoolsNetwork): DetailSection[] =>
  shadowAll(panel, DETAIL_SECTION).map((section) => ({
    title: text(shadow(section, '.detail-title')),
    keys: texts(section, '.k'),
    values: texts(section, '.v')
  }))

async function clickRow(panel: DevtoolsNetwork, index: number) {
  const row = rows(panel)[index]
  if (!row) {
    throw new Error(`no request row at index ${index}`)
  }
  row.click()
  await settle(panel)
}

async function clickTypeTab(panel: DevtoolsNetwork, label: string) {
  const tab = shadowAll(panel, TYPE_TAB).find(
    (button) => text(button) === label
  )
  if (!tab) {
    throw new Error(`no resource type tab labelled "${label}"`)
  }
  tab.click()
  await settle(panel)
}

async function search(panel: DevtoolsNetwork, query: string) {
  const input = shadow<HTMLInputElement>(panel, SEARCH)
  if (!input) {
    throw new Error('the network toolbar rendered no search input')
  }
  input.value = query
  input.dispatchEvent(new Event('input'))
  await settle(panel)
}

describe('wdio-devtools-network', () => {
  describe('request list', () => {
    it('renders one row per captured request', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(rows(panel)).toHaveLength(7)
    })

    it('renders a column header per request field', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(texts(panel, COLUMN_HEADERS)).toEqual([
        'Name',
        'Method',
        'Status',
        'Type',
        'Waterfall',
        'Duration',
        'Size'
      ])
    })

    it('names each row after the file its URL points at', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(texts(panel, NAME)).toEqual(expectedNames(loginNetwork.requests))
      expect(texts(panel, NAME)).toEqual([
        'login',
        'jquery-1.11.3.min.js',
        'session',
        'missing-avatar.png',
        'inter.woff2',
        'authenticate',
        'notifications'
      ])
    })

    it('renders the method of each request', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(texts(panel, METHOD)).toEqual([
        'GET',
        'GET',
        'POST',
        'GET',
        'GET',
        'GET',
        'GET'
      ])
    })

    it('renders the content type of each request', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(texts(panel, TYPE)).toEqual(expectedTypes(loginNetwork.requests))
      expect(texts(panel, TYPE)).toEqual([
        'text/html',
        'application/javascript',
        'application/json',
        'image',
        'font',
        'document',
        'fetch'
      ])
    })

    it('renders the duration and transferred size of each request', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(texts(panel, DURATION)).toEqual(
        expectedDurations(loginNetwork.requests)
      )
      expect(texts(panel, SIZE)).toEqual(expectedSizes(loginNetwork.requests))
      // The two "missing" glyphs differ: the panel writes an em dash for an
      // absent duration, `formatBytes` a hyphen for an absent size.
      expect(texts(panel, DURATION)).toEqual([
        '800ms',
        '400ms',
        '8ms',
        '120ms',
        '200ms',
        '40ms',
        '—'
      ])
      expect(texts(panel, SIZE)).toEqual([
        '12KB',
        '234KB',
        '320B',
        '-',
        '-',
        '-',
        '-'
      ])
    })

    // A 204 transfers 0 bytes and a cached or same-tick response measures 0 ms;
    // both are measurements the producers send (the page collector's
    // `#estimateSize` returns 0 for a body it could not read, nightwatch's
    // perf-log parser clamps a duration at 0). Both columns used to render them
    // as if nothing had been captured, which the in-flight row beside them —
    // where nothing really was — is here to keep apart.
    it('reports a zero duration and a zero size as measured values', async () => {
      const panel = await mountNetwork([emptyBody, loginNetwork.pending])

      expect(texts(panel, DURATION)).toEqual(['0ms', NO_VALUE])
      expect(texts(panel, SIZE)).toEqual(['0B', '-'])
    })

    it('draws no bar for a zero duration without dashing its cell', async () => {
      const panel = await mountNetwork([emptyBody, loginNetwork.pending])

      // A zero-width bar would read as a stray sliver, so the track stays empty
      // for both rows — the difference is what the duration cell reports.
      expect(shadowAll(panel, BAR)).toHaveLength(0)
      expect(
        shadowAll(panel, DURATION).map((cell) =>
          cell.classList.contains('req-dur-empty')
        )
      ).toEqual([false, true])
    })

    // Literals only, deliberately: routing the expectation through the same
    // helper the panel calls made this list agree with itself while it
    // contradicted the Type column above — a document row dotted `type-other`.
    it('marks each row with the dot of the type its Type column names', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(shadowAll(panel, TYPE_DOT).map(dotClassOf)).toEqual([
        'type-html',
        'type-js',
        'type-fetch',
        'type-image',
        'type-font',
        // A document with no response headers and no `.html` in its URL — its
        // dot follows the captured type, as the Type column already did.
        'type-html',
        'type-fetch'
      ])
    })
  })

  describe('status', () => {
    it('renders the status code of each finished request', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(texts(panel, STATUS)).toEqual([
        '200',
        '200',
        '200',
        '404',
        'ERR',
        '302',
        '—'
      ])
    })

    it('buckets 2xx as ok, 3xx as redirect and 4xx as error', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(shadowAll(panel, STATUS).map(kindClassOf)).toEqual(
        expectedKindClasses(loginNetwork.requests)
      )
      expect(shadowAll(panel, STATUS).map(kindClassOf)).toEqual([
        'kind-ok',
        'kind-ok',
        'kind-ok',
        'kind-error',
        'kind-error',
        'kind-redirect',
        'kind-pending'
      ])
    })

    it('renders a request that never got a status as pending', async () => {
      const panel = await mountNetwork([loginNetwork.pending])

      expect(text(shadow(panel, STATUS))).toBe('—')
      expect(kindClassOf(shadowAll(panel, STATUS)[0])).toBe('kind-pending')
    })

    // A transport failure reaches this panel as status 0 carrying the failure
    // text, as core's `handleBidiFetchError` closes a request on
    // `network.fetchError`. Read on truthiness, the row claimed the request
    // had no status yet: dashed and coloured pending, indistinguishable from
    // the in-flight row beside it.
    it('renders a request whose status is 0 as failed, not as still pending', async () => {
      const failed = networkRequest({
        id: 'req-dns',
        url: 'https://the-internet.herokuapp.com/api/absent',
        type: 'fetch',
        status: 0,
        statusText: 'net::ERR_NAME_NOT_RESOLVED',
        time: 30
      })
      const panel = await mountNetwork([failed, loginNetwork.pending])

      expect(texts(panel, STATUS)).toEqual(['ERR', '—'])
      expect(shadowAll(panel, STATUS).map(kindClassOf)).toEqual([
        'kind-error',
        'kind-pending'
      ])
    })

    it('summarises a status of 0 in the detail panel as the failure it was', async () => {
      const failed = networkRequest({
        id: 'req-dns',
        status: 0,
        statusText: 'net::ERR_NAME_NOT_RESOLVED'
      })
      const panel = await mountNetwork([failed])
      await clickRow(panel, 0)

      const [general] = detailSections(panel)
      expect(general.values[2]).toBe('ERR net::ERR_NAME_NOT_RESOLVED')
      expect(texts(panel, ERROR_VALUE)).toEqual([
        'ERR net::ERR_NAME_NOT_RESOLVED'
      ])
    })
  })

  describe('waterfall', () => {
    it('places every bar where its request ran in the stretch the list covers', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      const drawn = bars(panel)
      expect(drawn).toEqual([
        ...expectedBars(loginNetwork.requests),
        // The in-flight request draws no bar at all.
        null
      ])
      // The first request starts the column, and the ones after it start later.
      expect(drawn[0]?.left).toBe(0)
      expect(drawn[1]!.left).toBeGreaterThan(0)
    })

    it('draws no bar and dashes the duration of an in-flight request', async () => {
      const panel = await mountNetwork([loginNetwork.pending])

      expect(shadowAll(panel, BAR)).toHaveLength(0)
      expect(text(shadow(panel, DURATION))).toBe('—')
      expect(
        shadowAll(panel, DURATION)[0].classList.contains('req-dur-empty')
      ).toBe(true)
    })

    it("colours a failed request's bar as an error", async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(shadowAll(panel, BAR).map(kindClassOf)).toEqual([
        'kind-ok',
        'kind-ok',
        'kind-ok',
        'kind-error',
        'kind-error',
        'kind-redirect'
      ])
    })

    it('rescales the bars to the requests left after filtering', async () => {
      const unfiltered = await mountNetwork(loginNetwork.requests)
      const panel = await mountNetwork(loginNetwork.requests)
      await clickTypeTab(panel, 'JS')

      expect(bars(panel)).toEqual([{ left: 0, width: 100 }])
      expect(bars(unfiltered)[1]!.width).toBeLessThan(50)
    })
  })

  describe('detail panel', () => {
    it('renders no detail panel until a row is clicked', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(shadowAll(panel, DETAIL)).toHaveLength(0)
      expect(selectedRows(panel)).toHaveLength(0)
    })

    it('expands the clicked row into a detail panel and selects only that row', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickRow(panel, 2)

      expect(shadowAll(panel, DETAIL)).toHaveLength(1)
      expect(selectedRows(panel)).toHaveLength(1)
      expect(text(shadow(selectedRows(panel)[0], NAME))).toBe('session')
    })

    it("summarises the clicked request's URL, method, status, timing and size", async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickRow(panel, 2)

      const { api } = loginNetwork
      const [general] = detailSections(panel)
      expect(general.keys).toEqual([
        'Request URL',
        'Method',
        'Status',
        'Type',
        'Time',
        'Size'
      ])
      expect(general.values).toEqual([
        api.url,
        api.method,
        `${api.status} ${api.statusText}`,
        contentType(api),
        formatTime(api.time),
        formatBytes(api.size)
      ])
      expect(general.values).toEqual([
        'https://the-internet.herokuapp.com/api/session',
        'POST',
        '200 OK',
        'application/json',
        '8ms',
        '320B'
      ])
    })

    it('lists the request and response headers of the clicked request', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickRow(panel, 2)

      const sections = detailSections(panel)
      expect(sections.map((section) => section.title)).toEqual([
        'General',
        'Request Headers',
        'Request Body',
        'Response Headers',
        'Response Body'
      ])
      expect(sections[1].keys).toEqual(['content-type'])
      expect(sections[1].values).toEqual(['application/json'])
      expect(sections[3].keys).toEqual(['content-type'])
      expect(sections[3].values).toEqual(['application/json'])
    })

    it('pretty-prints a JSON request and response body', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickRow(panel, 2)

      const sections = detailSections(panel)
      // Re-indented from the captured wire body — `text()` then collapses the
      // indentation, so the assertion is on the reflow, not the whitespace.
      expect(sections[2].values).toEqual([
        prettyJson(loginNetwork.api.requestBody)
      ])
      expect(sections[4].values).toEqual([
        prettyJson(loginNetwork.api.responseBody)
      ])
      expect(sections[2].values).toEqual(['{ "sku": "AB-1", "qty": 2 }'])
      expect(sections[4].values).toEqual(['{ "ok": true, "items": 2 }'])
    })

    it('shows only the General section for a request with no headers or bodies', async () => {
      const panel = await mountNetwork([loginNetwork.pending])
      await clickRow(panel, 0)

      expect(detailSections(panel).map((section) => section.title)).toEqual([
        'General'
      ])
    })

    it('leaves out the timing and size of a request that has neither', async () => {
      const panel = await mountNetwork([loginNetwork.pending])
      await clickRow(panel, 0)

      const { pending } = loginNetwork
      const [general] = detailSections(panel)
      expect(general.keys).toEqual(['Request URL', 'Method', 'Status', 'Type'])
      expect(general.values).toEqual([
        pending.url,
        pending.method,
        NO_VALUE,
        contentType(pending)
      ])
      expect(general.values).toEqual([
        'https://the-internet.herokuapp.com/api/notifications?limit=4',
        'GET',
        '—',
        'fetch'
      ])
    })

    // The user-visible half of the same defect: expanding a 204 showed a General
    // card with no Time and no Size row at all, so a request that answered with
    // an empty body read as one whose timing and size were never captured.
    it('reports the zero timing and zero size of a 204 it expands', async () => {
      const panel = await mountNetwork([emptyBody])
      await clickRow(panel, 0)

      const [general] = detailSections(panel)
      expect(general.keys).toEqual([
        'Request URL',
        'Method',
        'Status',
        'Type',
        'Time',
        'Size'
      ])
      expect(general.values).toEqual([
        emptyBody.url,
        'DELETE',
        '204 No Content',
        contentType(emptyBody),
        '0ms',
        '0B'
      ])
    })

    it('leaves out the timing and size rows a request never carried', async () => {
      const panel = await mountNetwork([
        networkRequest({ id: 'req-untimed', time: undefined, size: undefined })
      ])
      await clickRow(panel, 0)

      // Read as the absence of the rows, not as empty cells: `texts()` answers
      // '' for both, which is how the dropped 204 rows above went unnoticed.
      expect(detailSections(panel)[0].keys).not.toContain('Time')
      expect(detailSections(panel)[0].keys).not.toContain('Size')
    })

    it('reports the transport error of a request that never got a status', async () => {
      const panel = await mountNetwork([loginNetwork.failedFont])
      await clickRow(panel, 0)

      const [general] = detailSections(panel)
      expect(general.keys).toEqual([
        'Request URL',
        'Method',
        'Status',
        'Type',
        'Time',
        'Error'
      ])
      // A request that reported an error before any status reads ERR in the card
      // just as it does in the list column, never the dash meaning "still going".
      expect(texts(panel, ERROR_VALUE)).toEqual([
        FAILED_STATUS_LABEL,
        'net::ERR_CONNECTION_REFUSED'
      ])
    })

    // A Safari or Appium session has no BiDi, so its network rows come from
    // the page's Resource Timing: no headers, no body, and outside Chromium no
    // status. The card has to say that is the browser's limit, or a dashed
    // status beside an empty headers list reads as a capture that failed.
    it('names the limit of a Resource Timing capture in the detail panel', async () => {
      const fromResourceTiming = networkRequest({
        id: 'req-rt',
        url: 'https://the-internet.herokuapp.com/login',
        method: '',
        status: undefined,
        type: 'document',
        time: 40,
        size: 1200,
        source: 'resource-timing'
      })
      const panel = await mountNetwork([fromResourceTiming])

      expect(text(shadow(panel, METHOD))).toBe(NO_VALUE)
      expect(text(shadow(panel, STATUS))).toBe(NO_VALUE)
      // Completed, on a browser that reports no status: not the pending colour
      // an in-flight request wears for as long as it is in flight.
      expect(kindClassOf(shadowAll(panel, STATUS)[0])).toBe('kind-unknown')

      await clickRow(panel, 0)
      const sections = detailSections(panel)
      expect(sections.map((section) => section.title)).toEqual(['General'])
      const [general] = sections
      expect(general.keys).toEqual([
        'Request URL',
        'Method',
        'Status',
        'Type',
        'Captured from',
        'Time',
        'Size'
      ])
      expect(general.values).toEqual([
        fromResourceTiming.url,
        NO_VALUE,
        NO_VALUE,
        'document',
        'Resource Timing: this browser exposes no status, headers or body for the request',
        '40ms',
        '1.2KB'
      ])
    })

    it('narrows the Resource Timing note to headers and body when a status was reported', async () => {
      // Chromium reports `responseStatus`, so there the status column is real.
      const panel = await mountNetwork([
        networkRequest({
          id: 'req-rt-chromium',
          method: 'GET',
          status: 200,
          type: 'script',
          source: 'resource-timing'
        })
      ])
      await clickRow(panel, 0)

      const [general] = detailSections(panel)
      expect(general.values[general.keys.indexOf('Status')]).toBe('200')
      expect(general.values[general.keys.indexOf('Captured from')]).toBe(
        'Resource Timing: this browser exposes no headers or body for the request'
      )
    })

    it('closes the detail panel when the selected row is clicked again', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickRow(panel, 2)
      await clickRow(panel, 2)

      expect(shadowAll(panel, DETAIL)).toHaveLength(0)
      expect(selectedRows(panel)).toHaveLength(0)
    })

    it('moves the detail panel to another row when that row is clicked', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickRow(panel, 2)
      await clickRow(panel, 0)

      expect(selectedRows(panel)).toHaveLength(1)
      expect(detailSections(panel)[0].values[0]).toBe(
        'https://the-internet.herokuapp.com/login'
      )
    })
  })

  describe('filtering', () => {
    it('narrows the list to one resource type when its tab is clicked', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickTypeTab(panel, 'JS')

      expect(text(shadow(panel, ACTIVE_TYPE_TAB))).toBe('JS')
      expect(texts(panel, NAME)).toEqual(['jquery-1.11.3.min.js'])
    })

    // The HTML tab used to match nothing: a document was only dotted HTML when
    // its response headers said `text/html`, and the tab filtered on the same
    // narrower rule. Both documents here must reach it, headers or not.
    it('narrows the list to every document when the HTML tab is clicked', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickTypeTab(panel, 'HTML')

      expect(texts(panel, NAME)).toEqual(['login', 'authenticate'])
    })

    it('starts with the All type tab active', async () => {
      const panel = await mountNetwork(loginNetwork.requests)

      expect(text(shadow(panel, ACTIVE_TYPE_TAB))).toBe('All')
    })

    it('narrows the list to requests whose file name matches the search', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await search(panel, 'jquery-1.11.3.min.js')

      expect(texts(panel, NAME)).toEqual(['jquery-1.11.3.min.js'])
    })

    // Matches inside the URL but outside the name the row shows, so only the
    // filter's URL clause can find it.
    it('narrows the list by a path segment that is not the file name', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await search(panel, 'js/vendor')

      expect(texts(panel, NAME)).toEqual(['jquery-1.11.3.min.js'])
    })

    // The name a row shows isn't always a slice of the URL it was captured
    // with — this host reaches the list punycoded. Searching it exercises the
    // name clause of the filter on its own; the URL clause can't match `xn--`.
    it('narrows the list by the name a row displays, not only by its URL', async () => {
      const internationalHost = networkRequest({
        id: 'req-idn',
        url: 'https://münchen.example/?q=1'
      })
      const panel = await mountNetwork([internationalHost, loginNetwork.script])
      await search(panel, 'xn--')

      expect(texts(panel, NAME)).toEqual(['xn--mnchen-3ya.example'])
    })

    it('narrows the list by status code', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await search(panel, '404')

      expect(texts(panel, NAME)).toEqual(['missing-avatar.png'])
    })

    it('reports that nothing matches when a resource type has no requests', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await clickTypeTab(panel, 'CSS')

      expect(rows(panel)).toHaveLength(0)
      expect(text(shadow(panel, FILTER_EMPTY))).toBe(
        'No requests match your filter'
      )
    })
  })

  describe('taking a request elsewhere', () => {
    const labels = (panel: DevtoolsNetwork) =>
      texts(panel, `${DETAIL} wdio-devtools-copy-button`)

    it('offers the request as a command and as code, and its answer', async () => {
      const panel = await mountNetwork([loginNetwork.api])
      rows(panel)[0].click()
      await settle(panel)

      expect(labels(panel)).toEqual(['cURL', 'fetch', 'Response'])
      expect(shadow(panel, '.copy-note')).toBeNull()
    })

    it('says when what was sent is missing from the copy', async () => {
      const panel = await mountNetwork([
        { ...loginNetwork.api, requestBody: undefined }
      ])
      rows(panel)[0].click()
      await settle(panel)

      expect(text(shadow(panel, '.copy-note'))).toContain('was not recorded')
    })

    it('saves the listed requests as a HAR file', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await search(panel, 'session')
      const saved: Blob[] = []
      const { createObjectURL } = URL
      URL.createObjectURL = (blob) => {
        saved.push(blob as Blob)
        return 'blob:none'
      }
      // The link is never in the page, so a test that let it click would leave the page.
      const { click: follow } = HTMLAnchorElement.prototype
      HTMLAnchorElement.prototype.click = () => {}
      try {
        shadow(panel, '.har-download')!.click()
        await new Promise((resolve) => setTimeout(resolve))
      } finally {
        URL.createObjectURL = createObjectURL
        HTMLAnchorElement.prototype.click = follow
      }
      const har = JSON.parse(await saved[0].text())

      expect(har.log.entries).toHaveLength(1)
      expect(har.log.entries[0].request.url).toBe(loginNetwork.api.url)
    })
  })

  describe('a link to one request', () => {
    const ask = (id: string) =>
      window.dispatchEvent(
        new CustomEvent(SELECT_REQUEST_EVENT, { detail: id })
      )

    it('selects the request and drops the filter that hid it', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      await search(panel, 'jquery')
      ask(loginNetwork.api.id)
      await settle(panel)

      expect(rows(panel)).toHaveLength(loginNetwork.requests.length)
      expect(text(shadow(panel, `${ROW}.selected ${NAME}`))).toBe('session')
      expect(shadowAll(panel, DETAIL)).toHaveLength(1)
    })

    it('keeps the selection when the request is not in this trace', async () => {
      const panel = await mountNetwork(loginNetwork.requests)
      ask('from-another-trace')
      await settle(panel)

      expect(shadowAll(panel, DETAIL)).toHaveLength(0)
    })
  })

  describe('empty state', () => {
    it('renders the network placeholder when no requests have been captured', async () => {
      const panel = await mountNetwork([])

      const placeholder = shadow(panel, PLACEHOLDER)
      expect(shadowAll(panel, PLACEHOLDER)).toHaveLength(1)
      expect(attrOf(placeholder, 'icon')).toBe(NETWORK_GLYPH)
      expect(attrOf(placeholder, 'heading')).toBe(
        'No network requests captured'
      )
      expect(attrOf(placeholder, 'description')).toBe(
        'Network requests will appear here as your tests run'
      )
    })

    // The copy is asserted inside the placeholder's own shadow root, not through
    // the panel's `textContent` — that stops at the placeholder's host and so
    // reads empty whether or not the words render.
    it('renders the copy it hands the placeholder as visible text', async () => {
      const panel = await mountNetwork([])
      const placeholder = shadow(panel, PLACEHOLDER)!

      expect(text(shadow(placeholder, EMPTY_HEADING))).toBe(
        'No network requests captured'
      )
      expect(text(shadow(placeholder, EMPTY_DETAIL))).toBe(
        'Network requests will appear here as your tests run'
      )
      expect(text(shadow(placeholder, EMPTY_ICON))).toBe(NETWORK_GLYPH)
    })

    it('explains the empty panel instead of drawing a loading skeleton', async () => {
      const panel = await mountNetwork([])
      const placeholder = shadow(panel, PLACEHOLDER)!

      expect(shadowAll(placeholder, SKELETON)).toHaveLength(0)
    })

    it('renders the placeholder before a provider supplies any requests', async () => {
      const panel = await mount<DevtoolsNetwork>(PANEL)

      expect(shadowAll(panel, PLACEHOLDER)).toHaveLength(1)
      expect(rows(panel)).toHaveLength(0)
    })

    it('renders no toolbar or column headers while the placeholder is showing', async () => {
      const panel = await mountNetwork([])

      expect(shadowAll(panel, TOOLBAR)).toHaveLength(0)
      expect(shadowAll(panel, COLUMN_HEADERS)).toHaveLength(0)
    })
  })
})
