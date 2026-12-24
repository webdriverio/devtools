import { describe, expect, it } from 'vitest'

import {
  isPassedThrough,
  pageResourcePath,
  passThroughCss,
  siteUrl
} from '../src/index.js'

const SHEET = 'https://site.test/css/site.css'

describe('siteUrl', () => {
  it.each([
    ['../a.css', 'https://site.test/a.css'],
    ['//cdn.test/a.css#x', 'https://cdn.test/a.css#x'],
    ['#id', undefined],
    ['  ', undefined],
    ['data:font/woff2,x', undefined],
    ['file:///etc/hosts', undefined],
    ['http://[', undefined]
  ])('reads %s as %s', (reference, url) => {
    expect(siteUrl(reference, SHEET)).toBe(url)
  })
})

describe('pageResourcePath', () => {
  it('carries the whole URL as one query value', () => {
    const url = 'https://site.test/a.css?v=1&x=2#y'
    const path = new URL(pageResourcePath(url), 'http://localhost')
    expect(path.searchParams.get('url')).toBe(url)
  })
})

describe('isPassedThrough', () => {
  it('takes an import and a font, not an image', () => {
    expect(isPassedThrough('import', 'https://site.test/a')).toBe(true)
    expect(isPassedThrough('url', 'https://site.test/a.WOFF2?v=1')).toBe(true)
    expect(isPassedThrough('url', 'https://site.test/a.png')).toBe(false)
  })
})

describe('passThroughCss', () => {
  it('sends imports and fonts through the server and makes the rest absolute', () => {
    expect(
      passThroughCss(
        '@import "b.css";@font-face{src:url(../f/i.woff2)}p{background:url(p.png)}a{fill:url(#g);src:url(data:x)}',
        SHEET
      )
    ).toBe(
      `@import "${pageResourcePath('https://site.test/css/b.css')}";` +
        `@font-face{src:url("${pageResourcePath('https://site.test/f/i.woff2')}")}` +
        'p{background:url("https://site.test/css/p.png")}a{fill:url(#g);src:url(data:x)}'
    )
  })
})
