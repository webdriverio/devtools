import type { NetworkRequest } from './types.js'
import { redirectTarget } from './network-twins.js'

/** The largest page body a WebDriver BiDi data collector keeps for one response (`maxEncodedDataSize`). */
export const PAGE_BODY_MAX_BYTES = 10_485_760

/** How long reading one kept page body (`network.getData`) may take before the row stays without it. */
export const PAGE_BODY_TIMEOUT_MS = 5000

const HTML_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i
const CHARSET = /;\s*charset\s*=\s*"?([^";\s]+)/i

// Read as UTF-8 text, so a PDF, an image or a page in another charset would be stored garbled.
function isUtf8Html(headers: NetworkRequest['responseHeaders']): boolean {
  const contentType = Object.entries(headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'content-type'
  )?.[1]
  if (contentType === undefined || !HTML_TYPE.test(contentType)) {
    return false
  }
  const charset = CHARSET.exec(contentType)?.[1]
  return charset === undefined || /^utf-?8$/i.test(charset)
}

/** Whether a response's HTML is read: a page load or form submit (its event names a navigation) answered with a UTF-8 page, not a followed redirect. */
export function keepsPageBody(
  navigation: unknown,
  row: Pick<NetworkRequest, 'url' | 'status' | 'responseHeaders'>
): boolean {
  const isNavigation =
    typeof navigation === 'string'
      ? navigation.length > 0
      : navigation !== null && navigation !== undefined
  return (
    isNavigation &&
    row.status !== undefined &&
    row.status > 0 &&
    redirectTarget(row) === undefined &&
    isUtf8Html(row.responseHeaders)
  )
}

/** The navigation id a page load's row is marked with: BiDi's string, or '' where a client wrapped it without the id (selenium-webdriver). */
export function navigationIdOf(navigation: unknown): string {
  if (typeof navigation === 'string') {
    return navigation
  }
  const id = (navigation as { navigationId?: unknown } | null | undefined)
    ?.navigationId
  return typeof id === 'string' ? id : ''
}
