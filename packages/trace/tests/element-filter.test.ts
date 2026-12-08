import { describe, it, expect } from 'vitest'

import {
  isUiAutomatorDriver,
  shouldIncludeElement
} from '../src/locators/element-filter.js'
import { getSuggestedLocators } from '../src/locators/locator-generation.js'
import type { JSONElement } from '../src/locators/types.js'
import { xmlToDOM } from '../src/locators/xml-parsing.js'

describe('isUiAutomatorDriver', () => {
  it('reads every UiAutomator driver as Android, whatever its case', () => {
    expect(isUiAutomatorDriver('UiAutomator2')).toBe(true)
    expect(isUiAutomatorDriver('uiautomator')).toBe(true)
    expect(isUiAutomatorDriver('Espresso-UiAutomator2')).toBe(true)
  })

  it('reads any other driver as iOS', () => {
    expect(isUiAutomatorDriver('XCUITest')).toBe(false)
    expect(isUiAutomatorDriver('Espresso')).toBe(false)
    expect(isUiAutomatorDriver('')).toBe(false)
  })
})

describe('shouldIncludeElement minAttributeCount', () => {
  const element = (attributes: JSONElement['attributes']): JSONElement => ({
    tagName: 'XCUIElementTypeApplication',
    attributes,
    children: [],
    path: '0'
  })

  it('does not count internal underscore-prefixed attributes', () => {
    const el = element({ name: 'Settings', _sourceXML: '<x/>' })
    expect(
      shouldIncludeElement(el, { minAttributeCount: 2 }, true, 'XCUITest')
    ).toBe(false)
  })

  it('counts real attributes toward the minimum', () => {
    const el = element({
      name: 'Settings',
      label: 'Settings',
      _sourceXML: '<x/>'
    })
    expect(
      shouldIncludeElement(el, { minAttributeCount: 2 }, true, 'XCUITest')
    ).toBe(true)
  })
})

describe('getSuggestedLocators platform branch', () => {
  const element: JSONElement = {
    tagName: 'XCUIElementTypeButton',
    attributes: { name: 'Submit', 'resource-id': 'app:id/submit' },
    children: [],
    path: '0'
  }

  it('builds Android strategies for a UiAutomator driver', () => {
    const xml =
      '<hierarchy><android.widget.Button resource-id="app:id/submit"/></hierarchy>'
    const strategies = getSuggestedLocators(
      { ...element, tagName: 'android.widget.Button' },
      xml,
      'UiAutomator2'
    ).map(([strategy]) => strategy)

    expect(strategies).toEqual(['id', 'xpath'])
  })

  it('keeps the accessibility id for a name containing a double quote', () => {
    const xml =
      '<AppiumAUT><XCUIElementTypeButton name="Say &quot;hi&quot;"/></AppiumAUT>'
    const [best] = getSuggestedLocators(
      { ...element, attributes: { name: 'Say "hi"' } },
      xml,
      'XCUITest',
      { sourceXML: xml, parsedDOM: xmlToDOM(xml), isAndroid: false }
    )
    expect(best).toEqual(['accessibility-id', '~Say "hi"'])
  })

  it('keeps the accessibility id for a name containing both quote types', () => {
    const xml =
      '<AppiumAUT><XCUIElementTypeButton name="It&apos;s &quot;hi&quot;"/></AppiumAUT>'
    const [best] = getSuggestedLocators(
      { ...element, attributes: { name: 'It\'s "hi"' } },
      xml,
      'XCUITest',
      { sourceXML: xml, parsedDOM: xmlToDOM(xml), isAndroid: false }
    )
    expect(best).toEqual(['accessibility-id', '~It\'s "hi"'])
  })

  it('keeps the accessibility id for a name containing a single quote without a parsed DOM', () => {
    const xml = '<AppiumAUT><XCUIElementTypeButton name="It\'s"/></AppiumAUT>'
    const [best] = getSuggestedLocators(
      { ...element, attributes: { name: "It's" } },
      xml,
      'XCUITest'
    )
    expect(best).toEqual(['accessibility-id', "~It's"])
  })

  it('builds iOS strategies for any other driver', () => {
    const xml = '<AppiumAUT><XCUIElementTypeButton name="Submit"/></AppiumAUT>'
    const strategies = getSuggestedLocators(element, xml, 'XCUITest').map(
      ([strategy]) => strategy
    )

    expect(strategies).toContain('accessibility-id')
    expect(strategies).not.toContain('uiautomator')
  })

  it('keeps the accessibility id for a name with an XML-escaped ampersand', () => {
    const xml =
      '<AppiumAUT><XCUIElementTypeButton name="Tom &amp; Jerry"/></AppiumAUT>'
    const [best] = getSuggestedLocators(
      { ...element, attributes: { name: 'Tom & Jerry' } },
      xml,
      'XCUITest'
    )
    expect(best).toEqual(['accessibility-id', '~Tom & Jerry'])
  })
})
