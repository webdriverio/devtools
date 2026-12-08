import { describe, it, expect } from 'vitest'

import {
  isDriverNetworkRow,
  isNetworkTwin,
  isPageCallRow,
  isRedirectHop,
  NETWORK_TWIN_TOLERANCE_MS,
  networkRowStart,
  pageCallBodies,
  redirectAnsweredAt,
  redirectKeepsBody,
  redirectTarget,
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

describe('redirectTarget / isRedirectHop', () => {
  const redirect = {
    url: 'https://site.test/a/form',
    status: 302,
    responseHeaders: { Location: 'done#top' },
    timestamp: 5000,
    wallTime: 1000,
    startTime: 40,
    endTime: 70
  }

  it('resolves a 3xx Location against its row, whatever the header case, without the fragment', () => {
    expect(redirectTarget(redirect)).toBe('https://site.test/a/done')
  })

  it('names no target for a row that is not a redirect or has no Location', () => {
    expect(redirectTarget({ ...redirect, status: 200 })).toBeUndefined()
    expect(redirectTarget({ ...redirect, status: undefined })).toBeUndefined()
    expect(redirectTarget({ ...redirect, responseHeaders: {} })).toBeUndefined()
    expect(redirectTarget({ ...redirect, url: 'not a url' })).toBeUndefined()
  })

  it('dates a row by its wallTime, or its timestamp without one, and its answer by its duration', () => {
    expect(networkRowStart(redirect)).toBe(1000)
    expect(networkRowStart({ timestamp: 5000 })).toBe(5000)
    expect(redirectAnsweredAt(redirect)).toBe(1030)
    expect(redirectAnsweredAt({ ...redirect, endTime: undefined })).toBe(1000)
  })

  it('takes the target URL sent after the redirect and within reach of its answer as the next hop', () => {
    const next = {
      url: 'https://site.test/a/done',
      timestamp: 1,
      wallTime: 1031
    }
    expect(isRedirectHop(redirect, next)).toBe(true)
    expect(isRedirectHop(redirect, { ...next, wallTime: 990 })).toBe(false)
    expect(
      isRedirectHop(redirect, {
        ...next,
        wallTime: 1030 + NETWORK_TWIN_TOLERANCE_MS + 1
      })
    ).toBe(false)
    expect(
      isRedirectHop(redirect, { ...next, url: 'https://site.test/other' })
    ).toBe(false)
  })

  it('sends the body on as fetch does: not for a POST answered 301/302, nor anything answered 303', () => {
    expect(redirectKeepsBody({ status: 307, method: 'POST' })).toBe(true)
    expect(redirectKeepsBody({ status: 308, method: 'PUT' })).toBe(true)
    expect(redirectKeepsBody({ status: 302, method: 'PUT' })).toBe(true)
    expect(redirectKeepsBody({ status: 301, method: 'patch' })).toBe(true)
    expect(redirectKeepsBody({ status: 302, method: 'POST' })).toBe(false)
    expect(redirectKeepsBody({ status: 301, method: 'post' })).toBe(false)
    expect(redirectKeepsBody({ status: 303, method: 'PUT' })).toBe(false)
    expect(redirectKeepsBody({ status: 200, method: 'PUT' })).toBe(false)
  })
})
