// The browser runner's test page links its favicon to https://webdriver.io, and
// the runner fails a spec on any resource the page fails to load. So a reset or
// slow connection to webdriver.io failed whichever spec was running, whatever
// it tested. This plugin swaps every icon link on that page for an inline image,
// so a component test makes no request outside the runner's own server.

import type { HtmlTagDescriptor, Plugin } from 'vite'

/** A 1 by 1 transparent PNG: an icon the browser never has to fetch. */
export const INLINE_FAVICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='

/** Matched against a tag with its whitespace collapsed to single spaces. */
const ICON_REL = /\brel ?= ?["']?(?:shortcut )?icon\b/i

function isIconLink(tag: string): boolean {
  return ICON_REL.test(tag.replace(/\s+/g, ' '))
}

/** The page without its `<link rel="icon">` tags, whatever their href or case. */
export function withoutIconLinks(html: string): string {
  const lower = html.toLowerCase()
  let out = ''
  let from = 0
  for (
    let at = lower.indexOf('<link', from);
    at !== -1;
    at = lower.indexOf('<link', from)
  ) {
    const end = lower.indexOf('>', at)
    if (end === -1) {
      break
    }
    const tag = html.slice(at, end + 1)
    out += html.slice(from, at) + (isIconLink(tag) ? '' : tag)
    from = end + 1
  }
  return out + html.slice(from)
}

const INLINE_ICON_TAG: HtmlTagDescriptor = {
  tag: 'link',
  attrs: { rel: 'icon', type: 'image/png', href: INLINE_FAVICON },
  injectTo: 'head'
}

/** The test page with its icon links replaced by the inline icon. */
export function transformTestPage(html: string): {
  html: string
  tags: HtmlTagDescriptor[]
} {
  return { html: withoutIconLinks(html), tags: [INLINE_ICON_TAG] }
}

export function localFavicon(): Plugin {
  return {
    name: 'devtools-component-test-local-favicon',
    // The runner passes its test page through `server.transformIndexHtml`.
    transformIndexHtml: transformTestPage
  }
}
