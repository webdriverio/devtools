import { describe, expect, it } from 'vitest'

import { keepsPageBody } from '../src/page-bodies.js'

const page = {
  url: 'https://site.test/login',
  status: 200,
  responseHeaders: { 'content-type': 'text/html' }
}

describe('keepsPageBody', () => {
  it('reads the body of a response that belongs to a navigation', () => {
    expect(keepsPageBody('nav-1', page)).toBe(true)
    // selenium-webdriver hands the navigation over as an object.
    expect(keepsPageBody({ navigation: 'nav-1' }, page)).toBe(true)
  })

  it('leaves a subresource or a fetch alone: its event names no navigation', () => {
    expect(keepsPageBody(null, page)).toBe(false)
    expect(keepsPageBody(undefined, page)).toBe(false)
    expect(keepsPageBody('', page)).toBe(false)
  })

  it('reads only a UTF-8 HTML page, so nothing is stored garbled', () => {
    const typed = (contentType: string) =>
      keepsPageBody('nav-1', {
        ...page,
        responseHeaders: { 'Content-Type': contentType }
      })
    expect(typed('application/xhtml+xml')).toBe(true)
    expect(typed('text/html; charset=UTF-8')).toBe(true)
    expect(typed('application/pdf')).toBe(false)
    expect(typed('text/html; charset=Shift_JIS')).toBe(false)
    expect(keepsPageBody('nav-1', { ...page, responseHeaders: {} })).toBe(false)
  })

  it('reads nothing for a redirect the browser followed, or a request that never got an answer', () => {
    expect(
      keepsPageBody('nav-1', {
        ...page,
        status: 303,
        responseHeaders: { location: '/secure', 'content-type': 'text/html' }
      })
    ).toBe(false)
    expect(keepsPageBody('nav-1', { ...page, status: 0 })).toBe(false)
    expect(keepsPageBody('nav-1', { url: page.url })).toBe(false)
  })
})
