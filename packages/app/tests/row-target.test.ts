import { describe, expect, it } from 'vitest'
import type { CommandLog } from '@wdio/devtools-shared'

import {
  actionText,
  rowLabel
} from '../src/components/workbench/actionItems/target.js'

const target = (command: string, extra: Partial<CommandLog> = {}) =>
  rowLabel({ command, args: [], timestamp: 0, ...extra }).target

describe('rowLabel', () => {
  it('is the locator a row acted through, never the text it typed', () => {
    expect(
      target('setValue', { args: ['#user', 'ada'], selector: '#user' })
    ).toBe('#user')
    expect(target('sendKeys', { args: ['ada'] })).toBeUndefined()
  })

  it('is the locator of a lookup, with or without its strategy', () => {
    expect(target('$', { args: ['#user'] })).toBe('#user')
    expect(target('findElement', { args: ['css selector', '#user'] })).toBe(
      '#user'
    )
    expect(target('findElement', { args: ['By.css selector("#user")'] })).toBe(
      '#user'
    )
    expect(
      target('findElement', {
        args: ['By.css selector("*[id=\\"user\\"]")']
      })
    ).toBe('*[id="user"]')
    expect(target('findElement', { args: ['By.link text("Log out")'] })).toBe(
      'link text "Log out"'
    )
  })

  it('is the path a navigation opened, or the host of a bare one', () => {
    expect(target('url', { args: ['https://shop.test/login?next=/'] })).toBe(
      '/login?next=/'
    )
    expect(target('get', { args: ['https://shop.test/'] })).toBe('shop.test')
    expect(target('get', { args: [{ url: 'https://shop.test/cart' }] })).toBe(
      '/cart'
    )
    expect(target('url', { args: ['/login'] })).toBe('/login')
    expect(target('url', { args: ['https://shop.test/#/login'] })).toBe(
      '/#/login'
    )
  })

  it('is nothing for a row recorded without arguments', () => {
    expect(
      target('url', { args: undefined as unknown as CommandLog['args'] })
    ).toBeUndefined()
  })

  it('says what an assertion expected, without its options', () => {
    const title = (printed: string) =>
      rowLabel({ command: 'toHaveUrl', args: [], timestamp: 0, title: printed })
        .name
    expect(
      title(
        'expect.toHaveUrl({"$$typeof":0,"sample":"/secure","inverse":false}, {"wait":5000})'
      )
    ).toBe('Expect.toHaveUrl("/secure")')
    expect(title('expect.toHaveText("Welcome", 3)')).toBe(
      'Expect.toHaveText("Welcome", 3)'
    )
    // Nothing would be left of these, or they are no JSON.
    expect(title('expect.toBeDisplayed({"wait":5000})')).toBe(
      'Expect.toBeDisplayed({"wait":5000})'
    )
    expect(title('expect.toMatch(/a+/)')).toBe('Expect.toMatch(/a+/)')
  })

  it("reads a trace's titled call as a live row reads", () => {
    const titled = (title: string, extra: Partial<CommandLog> = {}) =>
      actionText({ command: 'x', args: [], timestamp: 0, title, ...extra })

    expect(titled('Element.click("#user")', { selector: '#user' })).toBe(
      'click #user'
    )
    expect(titled('Element.fill("••••")', { selector: '#password' })).toBe(
      'fill #password'
    )
    expect(titled('Page.navigate("https://shop.test/cart")')).toBe(
      'navigate /cart'
    )
    expect(titled('Page.reload()')).toBe('reload')
    expect(titled('Element.getText()', { selector: 'h1' })).toBe('getText h1')
    expect(
      titled('Element.find("{"using":"css selector","value":"#finish h4"}")')
    ).toBe('find #finish h4')
    expect(titled('Element.find("{cut short")')).toBe('find {cut short')
    expect(titled('expect.toHaveText("Paid")')).toBe(
      'Expect.toHaveText("Paid")'
    )
  })
})
