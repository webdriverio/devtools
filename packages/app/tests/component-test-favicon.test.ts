import { crc32, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  INLINE_FAVICON,
  localFavicon,
  transformTestPage,
  withoutIconLinks
} from '../component-test-favicon.js'

/** The head of the page @wdio/browser-runner 10.2 serves for each spec. */
const RUNNER_PAGE = `<!doctype html>
<html>
  <head>
    <title>WebdriverIO Browser Test</title>
    <link rel="icon" type="image/x-icon" href="https://webdriver.io/img/favicon.png">
    <link rel="stylesheet" href="/mocha.css">
  </head>
  <body></body>
</html>`

describe('withoutIconLinks', () => {
  it("drops the runner's external favicon and keeps every other tag", () => {
    const html = withoutIconLinks(RUNNER_PAGE)

    expect(html).not.toContain('webdriver.io')
    expect(html).toContain('<link rel="stylesheet" href="/mocha.css">')
    expect(html).toContain('<title>WebdriverIO Browser Test</title>')
  })

  it('drops an icon link however its rel is written', () => {
    for (const tag of [
      '<link rel=\'icon\' href="https://x/a.png">',
      '<link href="https://x/a.ico" rel="shortcut icon">',
      '<LINK REL=ICON href="https://x/a.ico">',
      '<link rel = "icon" href="https://x/a.ico" />'
    ]) {
      expect(withoutIconLinks(`<head>${tag}</head>`)).toBe('<head></head>')
    }
  })

  it('leaves a page without an icon link unchanged', () => {
    const page = '<head><link rel="preload" href="/a.js"></head><link'
    expect(withoutIconLinks(page)).toBe(page)
  })
})

describe('localFavicon', () => {
  it('serves the page with only the inline icon', () => {
    const result = transformTestPage(RUNNER_PAGE)

    expect(result.html).not.toContain('webdriver.io')
    expect(result.tags).toEqual([
      {
        tag: 'link',
        attrs: { rel: 'icon', type: 'image/png', href: INLINE_FAVICON },
        injectTo: 'head'
      }
    ])
    expect(localFavicon().transformIndexHtml).toBe(transformTestPage)
  })

  it('inlines a well-formed PNG, so the icon itself cannot fail to load', () => {
    const png = Buffer.from(INLINE_FAVICON.split(',')[1]!, 'base64')
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    )
    const types: string[] = []
    for (let at = 8; at < png.length;) {
      const length = png.readUInt32BE(at)
      const typeAndData = png.subarray(at + 4, at + 8 + length)
      expect(crc32(typeAndData)).toBe(png.readUInt32BE(at + 8 + length))
      const type = typeAndData.subarray(0, 4).toString()
      types.push(type)
      if (type === 'IDAT') {
        // One row: the filter byte and one RGBA pixel.
        expect(inflateSync(typeAndData.subarray(4))).toHaveLength(5)
      }
      at += 12 + length
    }
    expect(types).toEqual(['IHDR', 'IDAT', 'IEND'])
  })
})
