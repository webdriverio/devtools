import { $$, expect } from '@wdio/globals'
import {
  accessibilityTreeScript,
  type TestRunnerId
} from '@wdio/devtools-shared'
import { pickedLocator } from '@components/browser/picked-locator.js'
import { matchSelector } from '@components/browser/selector-match.js'
import type { DevtoolsSelectorTester } from '@components/browser/selector-tester.js'
import '@components/browser/selector-tester.js'

import { mount, settle } from '../../support/mount.js'
import { shadow, text } from '../../support/queries.js'

const TAG = 'wdio-devtools-selector-tester'
const INPUT = 'input'
const VERDICT = 'output'
const BOX = '.__wdio-tried-selector__'
const AIM = '.__wdio-pick-aim__'

const verdict = (el: DevtoolsSelectorTester): string =>
  text(shadow(el, VERDICT))

const PAGE = `
  <form id="sign-in" class="card wide">
    <label for="user">Username</label><input id="user" name="user" />
    <label>Password <input type="password" placeholder="Your password" /></label>
    <button type="submit" class="primary big" aria-label="Send it">Sign in</button>
    <button type="button"><span>Sign</span> in</button>
    <button type="button" hidden>Sign in later</button>
  </form>
  <nav data-area="main"><a href="/a">Home</a> <a href="/b"> Home page </a></nav>
  <div class="note">Note <div>Home</div></div><p>It's "quoted"</p>
  <div class="note">Home sweet home</div>
  <img alt="Logo" /><p title="Hint">SIGN IN</p>`

/** The forms a WebdriverIO test may use that both a BiDi session and a replayed page can answer. */
const SELECTORS = [
  '#user',
  'form button',
  '[type="button"]',
  '//button',
  '(//a)[2]',
  '=Home',
  '*=Home',
  'button=Sign in',
  'button*=Sign',
  '.primary=Sign in',
  '.note*=Home',
  'div*=Home',
  'div=Home',
  '#sign*=Password',
  'nav[data-area]*=Home',
  'form[id="sign-in"]*=Username',
  'p.=sign in',
  'p.*=sign',
  'p*=It\'s "quoted"',
  'aria/Username',
  'aria/Password',
  'aria/Your password',
  'aria/Send it',
  'aria/Logo',
  'aria/Hint'
]

describe('the selector bar', () => {
  let frame: HTMLIFrameElement
  let page: Document

  beforeEach(() => {
    frame = document.createElement('iframe')
    frame.style.cssText = 'width:600px;height:400px'
    document.body.append(frame)
    page = frame.contentDocument!
    page.body.innerHTML = PAGE
  })
  afterEach(() => frame.remove())

  const open = (props: Record<string, unknown> = {}) =>
    mount<DevtoolsSelectorTester>(TAG, {
      page: () => page,
      runner: 'mocha',
      ...props
    })

  const type = async (el: DevtoolsSelectorTester, selector: string) => {
    const input = shadow<HTMLInputElement>(el, INPUT)!
    input.value = selector
    input.dispatchEvent(new Event('input'))
    await settle(el)
  }

  it('finds what WebdriverIO itself finds, for each form it takes', async () => {
    const live = document.createElement('div')
    live.innerHTML = PAGE
    document.body.append(live)
    const compared: { selector: string; real: number; tried: unknown }[] = []
    for (const selector of SELECTORS) {
      const tried = matchSelector(document, selector, 'mocha')
      compared.push({
        selector,
        real: (await $$(selector).getElements()).length,
        tried: 'elements' in tried ? tried.elements.length : tried.problem
      })
    }
    live.remove()
    expect(
      compared.filter(({ real, tried }) => !real || real !== tried)
    ).toEqual([])
  })

  it('counts and boxes the matches as the selector is typed', async () => {
    const el = await open()
    await type(el, 'a')
    expect(verdict(el)).toBe('2 matches')
    expect(page.querySelectorAll(BOX).length).toBe(2)

    await type(el, '=Home')
    expect(verdict(el)).toBe('1 match')
    expect(page.querySelectorAll(BOX).length).toBe(1)
  })

  it('keeps its boxes on what they mark when a part of the page scrolls', async () => {
    page.body.innerHTML =
      '<div id="list" style="height:100px;overflow:auto"><p style="height:300px"></p><a href="/a">Home</a><p style="height:300px"></p></div>'
    await open({ selector: 'a' })
    const list = page.querySelector('#list')!
    const topOf = (selector: string) =>
      page.querySelector(selector)!.getBoundingClientRect().top
    const before = topOf('a')
    const scrolled = new Promise((resolve) =>
      list.addEventListener('scroll', resolve, { once: true })
    )
    list.scrollTop += 40
    await scrolled
    expect(topOf('a')).toBeCloseTo(before - 40)
    expect(topOf(BOX)).toBeCloseTo(topOf('a'))
  })

  it('does not count the boxes it draws', async () => {
    const el = await open({ selector: 'div' })
    const before = verdict(el)
    el.refresh()
    await settle(el)
    expect(verdict(el)).toBe(before)
  })

  it('reads the page without the boxes drawn on it, and leaves those where they are', async () => {
    await open({ selector: 'nav a' })
    const drawn = page.body.innerHTML
    expect(page.querySelectorAll(BOX).length).toBe(2)
    const last = [...page.body.children].filter((child) => !child.matches(BOX))
    expect(matchSelector(page, 'body > :last-child', 'mocha')).toEqual({
      elements: [last[last.length - 1]]
    })
    expect(page.body.innerHTML).toBe(drawn)
  })

  it('says when nothing matches, a match is hidden or the selector is broken', async () => {
    const el = await open()
    await type(el, '#gone')
    expect(verdict(el)).toBe('No match in the replayed page')
    await type(el, 'button=Sign in later')
    expect(verdict(el)).toBe('1 match, not visible')
    await type(el, 'div[')
    expect(verdict(el)).toBe('Not a valid CSS selector')
    await type(el, '//a[')
    expect(verdict(el)).toBe('Not a valid XPath')
  })

  const pick = async (el: DevtoolsSelectorTester, target: Element) => {
    el.togglePicking()
    await settle(el)
    const { x, y } = target.getBoundingClientRect()
    target.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        clientX: x + 2,
        clientY: y + 2
      })
    )
    await settle(el)
  }

  it('gives a picked element a locator that finds only it', async () => {
    for (const runner of ['mocha', 'selenium-webdriver', 'nightwatch']) {
      for (const target of page.body.querySelectorAll('*')) {
        const { width } = target.getBoundingClientRect()
        const control = target.closest('a, button') ?? target
        const selector = pickedLocator(control, runner as TestRunnerId)
        const match = matchSelector(page, selector, runner as TestRunnerId)
        expect({ selector, width, match }).toEqual({
          selector,
          width,
          match: { elements: [control] }
        })
      }
    }
  })

  it('tells apart two elements that share an id', async () => {
    page.body.innerHTML =
      '<ul><li id="row"><b></b></li><li id="row"><b></b></li></ul>'
    for (const target of page.querySelectorAll('b')) {
      const selector = pickedLocator(target, 'mocha')
      expect(matchSelector(page, selector, 'mocha')).toEqual({
        elements: [target]
      })
    }
  })

  it('names an element as the captured page snapshot does', async () => {
    for (const runner of ['mocha', 'nightwatch'] as const) {
      const { eval: run } = frame.contentWindow as unknown as {
        eval: (script: string) => unknown
      }
      const captured = run(accessibilityTreeScript(true, runner)) as {
        selector: string
      }[]
      // A captured path always has up to four steps; a picked one stops where it is unique.
      const selectors = captured
        .map(({ selector }) => selector)
        .filter((selector) => selector && !selector.includes(' > '))
      expect(selectors.length).toBeGreaterThan(5)
      for (const selector of selectors) {
        const match = matchSelector(page, selector, runner)
        const [found] = 'elements' in match ? match.elements : []
        // WebdriverIO skips an element whose text is shared with one of the same tag inside it.
        if (found) {
          expect(pickedLocator(found, runner)).toBe(selector)
        }
      }
    }
  })

  it('takes the button around the text that was clicked', async () => {
    const el = await open()
    await pick(el, page.querySelector('button span')!)
    expect(page.querySelector(el.selector)?.localName ?? el.selector).toContain(
      'button'
    )
    expect(verdict(el)).toBe('1 match')
  })

  it('shows the locator under the pointer while picking, and clears it', async () => {
    const el = await open()
    el.togglePicking()
    await settle(el)
    const user = page.querySelector('#user')!
    const { x, y } = user.getBoundingClientRect()
    user.dispatchEvent(
      new MouseEvent('mousemove', {
        bubbles: true,
        clientX: x + 2,
        clientY: y + 2
      })
    )
    await settle(el)
    expect(verdict(el)).toBe('#user')
    expect(page.querySelector(AIM)?.textContent).toBe('#user')
    el.togglePicking()
    await settle(el)
    expect(page.querySelector(AIM)).toBe(null)
  })

  it('leaves the page as it was when it closes', async () => {
    const el = await open({ selector: 'a' })
    expect(page.querySelectorAll(BOX).length).toBe(2)
    el.remove()
    expect(page.querySelectorAll(BOX).length).toBe(0)
  })
})
