// The replayed page's stylesheets and fonts: a loaded trace's stored copies as blob URLs, a live run's through the dashboard's server.

import {
  isPassedThrough,
  pageResourcePath,
  rewriteCssUrls,
  siteUrl
} from '@wdio/devtools-shared'

import { BROWSER_BLOB_URLS, type BlobUrls } from '../../utils/blob-urls.js'

/** Rewrites the URLs of one replayed document, resolved against its own URL. */
export interface ResourceRewriter {
  /** Where a `<link href>` is read instead, or undefined to keep the live one; `stylesheet` when that link is one. */
  href(url: string, stylesheet: boolean): string | undefined
  /** CSS text with its references pointing where they are read instead. */
  css(text: string): string
}

/** A stored resource read out of the trace: a stylesheet as text, since it is rewritten before use, a font as it is. */
export type StoredPageResource = { url: string; mimeType: string } & (
  { kind: 'stylesheet'; text: string } | { kind: 'font'; blob: Blob }
)

/** The absolute URL a reference names, or undefined for one that loads nothing (inline data, an in-document `#id`). */
function absolute(url: string, base: string): string | undefined {
  const trimmed = url.trim()
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:')
  ) {
    return undefined
  }
  try {
    const resolved = new URL(trimmed, base)
    resolved.hash = ''
    return resolved.href
  } catch {
    return undefined
  }
}

const FONT_TYPE = /^(font\/|application\/(font-|x-font-|vnd\.ms-fontobject))/i

/** The blob's type from its kind, never from the trace alone: a crafted trace must not make a blob a document. */
function fontType(mimeType: string): string {
  return FONT_TYPE.test(mimeType) ? mimeType : 'application/octet-stream'
}

/** Whether a `<link>` loads a stylesheet, or preloads one: a page often turns that link into its stylesheet later. */
export function isStylesheetLink(rel: unknown, as: unknown): boolean {
  const rels = typeof rel === 'string' ? rel.toLowerCase().split(/\s+/) : []
  return (
    rels.includes('stylesheet') ||
    (rels.includes('preload') && String(as).toLowerCase() === 'style')
  )
}

export class ArchivedResources {
  readonly #blobs: BlobUrls
  #byUrl = new Map<string, StoredPageResource>()
  #blobUrls = new Map<string, string>()
  /** The live dashboard's own origin, whose server fetches what no trace stored. */
  #server?: string
  /** Stylesheets mid-rewrite, so an `@import` cycle ends at the live URL. */
  #resolving = new Set<string>()

  constructor(blobs: BlobUrls = BROWSER_BLOB_URLS) {
    this.#blobs = blobs
  }

  /** Reads a live run's stylesheets and fonts through the dashboard's server at `origin`, until a trace is loaded. */
  passThrough(origin: string): void {
    this.#server = origin
  }

  /** Replaces the loaded trace's resources, revoking the previous trace's blobs. */
  load(resources: readonly StoredPageResource[]): void {
    this.clear()
    this.#server = undefined
    for (const resource of resources) {
      this.#byUrl.set(resource.url, resource)
    }
  }

  clear(): void {
    for (const url of this.#blobUrls.values()) {
      this.#blobs.revoke(url)
    }
    this.#blobUrls.clear()
    this.#byUrl.clear()
  }

  /** A stored URL's blob URL, built on first use, a stylesheet's dependencies before it. */
  urlFor(url: string): string | undefined {
    const existing = this.#blobUrls.get(url)
    if (existing) {
      return existing
    }
    const resource = this.#byUrl.get(url)
    if (!resource || this.#resolving.has(url)) {
      return undefined
    }
    this.#resolving.add(url)
    try {
      const blob =
        resource.kind === 'stylesheet'
          ? new Blob([this.#rewrite(resource.text, url)], { type: 'text/css' })
          : new Blob([resource.blob], { type: fontType(resource.mimeType) })
      const blobUrl = this.#blobs.create(blob)
      this.#blobUrls.set(url, blobUrl)
      return blobUrl
    } catch (err) {
      console.warn(
        `Stored copy of ${url} is unreadable; replaying it live.`,
        err
      )
      return undefined
    } finally {
      this.#resolving.delete(url)
    }
  }

  /** The rewriter for a document at `baseUrl`; undefined when the trace stored nothing and no live server helps, so replay is untouched. */
  rewriterFor(baseUrl: string): ResourceRewriter | undefined {
    if (this.#byUrl.size === 0 && !this.#server) {
      return undefined
    }
    return {
      href: (url, stylesheet) => {
        const resolved = absolute(url, baseUrl)
        const stored = resolved && this.urlFor(resolved)
        return stored || !stylesheet ? stored : this.#served(url, baseUrl)
      },
      css: (text) => this.#rewrite(text, baseUrl)
    }
  }

  /** The rewriter for the replayed document `node` sits in, resolved against its `<base href>`. */
  rewriterForNode(node: Node): ResourceRewriter | undefined {
    const base = node.ownerDocument?.baseURI
    return base ? this.rewriterFor(base) : undefined
  }

  /** The URL at which the live dashboard's server answers for a reference to a site; undefined without one. */
  #served(reference: string, baseUrl: string): string | undefined {
    const url = this.#server && siteUrl(reference, baseUrl)
    return url ? `${this.#server}${pageResourcePath(url)}` : undefined
  }

  /** An attribute a mutation sets, pointed at the copies: a style attribute's CSS, a stylesheet link's href. */
  attributeValue(el: Element, name: string, value: string): string {
    const onLink = el.tagName === 'LINK'
    const isLinkHref = name === 'href' && onLink
    const isLinkHash = name === 'integrity' && onLink
    const rewrite =
      name === 'style' || isLinkHref || isLinkHash
        ? this.rewriterForNode(el)
        : undefined
    if (!rewrite) {
      return value
    }
    if (isLinkHash) {
      return ''
    }
    if (!isLinkHref) {
      return rewrite.css(value)
    }
    const href = rewrite.href(
      value,
      isStylesheetLink(el.getAttribute('rel'), el.getAttribute('as'))
    )
    if (href !== undefined) {
      // The page may have set it first, on the link that had no address yet.
      el.removeAttribute('integrity')
    }
    return href ?? value
  }

  /** Text a mutation sets inside `parent`, rewritten when the parent is a `<style>`. */
  textValue(parent: Element, text: string): string {
    const rewrite =
      parent.tagName === 'STYLE' ? this.rewriterForNode(parent) : undefined
    return rewrite ? rewrite.css(text) : text
  }

  /** Stored references become blobs, and a live run's stylesheets and fonts go through the server; any other becomes absolute, since a blob stylesheet has no base of its own to resolve it against. */
  #rewrite(css: string, baseUrl: string): string {
    return rewriteCssUrls(css, (ref) => {
      const resolved = absolute(ref.url, baseUrl)
      if (!resolved) {
        return undefined
      }
      const served = isPassedThrough(ref.kind, resolved)
        ? this.#served(ref.url, baseUrl)
        : undefined
      // With its `#fragment`, which names the part of an SVG sprite to draw.
      return (
        this.urlFor(resolved) ?? served ?? new URL(ref.url.trim(), baseUrl).href
      )
    })
  }
}

/** The loaded trace's resources; the data manager loads them with each trace. */
export const archivedResources = new ArchivedResources()
