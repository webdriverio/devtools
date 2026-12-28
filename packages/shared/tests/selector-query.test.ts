import { describe, expect, it } from 'vitest'
import { selectorQuery, xpathLiteral } from '@wdio/devtools-shared'

const css = (value: string) => ({ kind: 'css', value })
const xpath = (value: string) => ({ kind: 'xpath', value })

describe('selectorQuery', () => {
  it('leaves CSS and XPath as they are for every runner', () => {
    for (const runner of [
      'mocha',
      'selenium-webdriver',
      'nightwatch'
    ] as const) {
      expect(selectorQuery(' button[type="submit"] ', runner)).toEqual(
        css('button[type="submit"]')
      )
      expect(selectorQuery('a[href*="x=y"]', runner)).toEqual(
        css('a[href*="x=y"]')
      )
      expect(selectorQuery('(//a[1])[2]', runner)).toEqual(xpath('(//a[1])[2]'))
    }
  })

  it('reads a WebdriverIO text form only where the runner has one', () => {
    expect(selectorQuery('button=Sign in', 'mocha').kind).toBe('xpath')
    expect(selectorQuery('button=Sign in').kind).toBe('xpath')
    expect(selectorQuery('button=Sign in', 'nightwatch')).toEqual(
      css('button=Sign in')
    )
  })

  it('takes a strategy named in front of the value', () => {
    expect(selectorQuery('id:a"b', 'mocha')).toEqual(css('[id="a\\"b"]'))
    expect(selectorQuery('id=user', 'mocha')).toEqual(css('[id="user"]'))
    expect(selectorQuery('xpath:.//b', 'mocha')).toEqual(xpath('.//b'))
    expect(selectorQuery('<my-item />', 'mocha')).toEqual(css('my-item'))
  })

  it('says why a form cannot be tried', () => {
    for (const selector of [
      '>>>.inside',
      'role/button[name="Go"]',
      '[role=button]',
      '~login'
    ]) {
      expect(selectorQuery(selector, 'mocha')).toMatchObject({
        kind: 'unsupported',
        reason: expect.any(String)
      })
    }
  })
})

describe('xpathLiteral', () => {
  it('quotes text holding either quote, or both', () => {
    expect(xpathLiteral('plain')).toBe('"plain"')
    expect(xpathLiteral('say "hi"')).toBe('\'say "hi"\'')
    expect(xpathLiteral('it\'s "it"')).toBe(
      'concat("it\'s ", \'"\', "it", \'"\', "")'
    )
  })
})
