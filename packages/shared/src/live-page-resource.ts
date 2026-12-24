// HTTP contract for a live run's page styling: the dashboard asks its own server for a replayed page's
// stylesheets and fonts, since a browser refuses a font of another site that sends no CORS headers.

import { rewriteCssUrls, type CssUrlReference } from './css-urls.js'
import { isFontUrl } from './page-resources.js'

/** Answers a stylesheet or font of the replayed page, and redirects to the site for anything else. */
export const PAGE_RESOURCE_API = {
  get: '/api/page-resource'
} as const

/** The path on the dashboard's server that answers for `url`. */
export function pageResourcePath(url: string): string {
  return `${PAGE_RESOURCE_API.get}?url=${encodeURIComponent(url)}`
}

/** The absolute http(s) URL a page's reference names, or undefined for one that loads nothing from a site (inline data, an in-document `#id`). */
export function siteUrl(reference: string, base: string): string | undefined {
  const trimmed = reference.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return undefined
  }
  try {
    const url = new URL(trimmed, base)
    return /^https?:$/.test(url.protocol) ? url.href : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether the server fetches what a stylesheet references: another stylesheet, or a font.
 * shortcut: a font is told by its extension, tell it by its `@font-face` when a site serves one without.
 */
export function isPassedThrough(kind: CssUrlReference['kind'], url: string) {
  return kind === 'import' || isFontUrl(url)
}

/** A stylesheet served from the dashboard: what it imports and its fonts come through the server too, the rest from the site. */
export function passThroughCss(css: string, sheetUrl: string): string {
  return rewriteCssUrls(css, (ref) => {
    const url = siteUrl(ref.url, sheetUrl)
    return url && isPassedThrough(ref.kind, url) ? pageResourcePath(url) : url
  })
}
