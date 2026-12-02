import { describe, it, expect } from 'vitest'

import {
  isDriverNetworkRow,
  isNetworkTwin,
  isPageCallRow,
  NETWORK_TWIN_TOLERANCE_MS,
  pageCallBodies,
  sameRequestUrl
} from '../src/network-twins.js'

const page = {
  url: '/api/user',
  method: 'GET',
  type: 'fetch' as const,
  timestamp: 1000
}
const driver = {
  url: 'https://site.test/api/user',
  method: 'GET',
  type: 'fetch' as const,
  timestamp: 1400,
  wallTime: 1002
}

describe('isDriverNetworkRow / isPageCallRow', () => {
  it('tells a driver row by its wallTime and a page call by fetch/xhr with no source', () => {
    expect(isDriverNetworkRow(driver)).toBe(true)
    expect(isDriverNetworkRow(page)).toBe(false)
    expect(isPageCallRow(page)).toBe(true)
    expect(isPageCallRow({ ...page, type: 'xhr' })).toBe(true)
    expect(isPageCallRow(driver)).toBe(false)
    expect(isPageCallRow({ ...page, source: 'resource-timing' })).toBe(false)
    expect(isPageCallRow({ ...page, type: 'script' })).toBe(false)
  })
})

describe('sameRequestUrl', () => {
  it('compares an absolute page URL whole, query included', () => {
    expect(sameRequestUrl(driver.url, driver.url)).toBe(true)
    expect(sameRequestUrl(`${driver.url}?a=1`, driver.url)).toBe(false)
  })

  it('compares a root-relative URL with the whole path and query', () => {
    expect(sameRequestUrl('/api/user', driver.url)).toBe(true)
    expect(sameRequestUrl('/user', driver.url)).toBe(false)
    expect(sameRequestUrl('/api/user', `${driver.url}?a=1`)).toBe(false)
  })

  it('matches a document-relative URL at a path boundary', () => {
    expect(sameRequestUrl('./user', driver.url)).toBe(true)
    expect(sameRequestUrl('user', 'https://site.test/apiuser')).toBe(false)
    expect(sameRequestUrl('', driver.url)).toBe(false)
  })

  it('ignores the fragment and matches a protocol-relative URL without its scheme', () => {
    expect(sameRequestUrl('/api/user#top', driver.url)).toBe(true)
    expect(sameRequestUrl('//site.test/api/user', driver.url)).toBe(true)
  })
})

describe('isNetworkTwin', () => {
  it('pairs a page call with a driver row of the same method and URL started within the tolerance', () => {
    expect(isNetworkTwin(page, driver)).toBe(true)
    expect(
      isNetworkTwin(page, {
        ...driver,
        wallTime: page.timestamp + NETWORK_TWIN_TOLERANCE_MS + 1
      })
    ).toBe(false)
    expect(isNetworkTwin({ ...page, method: 'POST' }, driver)).toBe(false)
    expect(isNetworkTwin(driver, page)).toBe(false)
  })
})

describe('pageCallBodies', () => {
  it('carries only the bodies the page row has', () => {
    expect(pageCallBodies({ requestBody: 'q', responseBody: 'r' })).toEqual({
      requestBody: 'q',
      responseBody: 'r'
    })
    expect(pageCallBodies({ responseBody: '' })).toEqual({ responseBody: '' })
    expect(pageCallBodies({})).toEqual({})
  })
})
