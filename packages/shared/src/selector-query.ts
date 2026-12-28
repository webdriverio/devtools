// What a selector asks a page for, by the rules of the framework that wrote it, so a recorded page answers it as the browser did.

import { isXPathLocator, locatorDialect } from './locator-dialect.js'
import type { TestRunnerId } from './types.js'

export type SelectorQuery =
  | { kind: 'css' | 'xpath'; value: string }
  /** A form that cannot be asked of a recorded page; `reason` is shown to the user. */
  | { kind: 'unsupported'; reason: string }

/** `<tag .class|#id [attr="value"] . *>=text`, WebdriverIO's text form, in its own parts. */
const TEXT_FORM = new RegExp(
  [
    /^([a-z0-9|-]*)/,
    /(?:(\.|#)(-?[_a-zA-Z]+[_a-zA-Z0-9-]*))?/,
    /(?:\[(-?[_a-zA-Z]+[_a-zA-Z0-9-]*)(?:=(?:"|')([a-zA-Z0-9\-_. ]+)(?:"|'))?\])?/,
    /(\.)?/,
    /(\*)?=(.+)$/
  ]
    .map(({ source }) => source)
    .join('')
)

/** Past this the text form's pattern, which takes quadratic time, is not tried. */
const MAX_TEXT_FORM_CHARS = 1000

const STRATEGY =
  /^(css selector|xpath|id|name|tag name|class name|link text|partial link text):(.+)/

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const LOWER = UPPER.toLowerCase()

const css = (value: string): SelectorQuery => ({ kind: 'css', value })
const xpath = (value: string): SelectorQuery => ({ kind: 'xpath', value })
const unsupported = (reason: string): SelectorQuery => ({
  kind: 'unsupported',
  reason
})

/** `text` as an XPath string, which has no escapes: one holding both quote kinds is joined from parts. */
export function xpathLiteral(text: string): string {
  if (!text.includes('"')) {
    return `"${text}"`
  }
  if (!text.includes("'")) {
    return `'${text}'`
  }
  return `concat(${text
    .split('"')
    .map((part) => `"${part}"`)
    .join(", '\"', ")})`
}

const attributeIs = (name: string, value: string): string =>
  `[${name}="${value.replace(/["\\]/g, '\\$&')}"]`

const linkText = (text: string): SelectorQuery =>
  xpath(`//a[normalize-space(.) = ${xpathLiteral(text.trim())}]`)
const partialLinkText = (text: string): SelectorQuery =>
  xpath(`//a[contains(normalize-space(.), ${xpathLiteral(text.trim())})]`)

function byStrategy(using: string, value: string): SelectorQuery {
  switch (using) {
    case 'xpath':
      return xpath(value)
    case 'id':
      return css(attributeIs('id', value))
    case 'name':
      return css(attributeIs('name', value))
    case 'class name':
      return css(`.${value}`)
    case 'link text':
      return linkText(value)
    case 'partial link text':
      return partialLinkText(value)
    default:
      return css(value)
  }
}

/** WebdriverIO's `aria/<name>`: the ways it finds an element by accessible name, in its order. */
function byAriaName(name: string): SelectorQuery {
  const is = xpathLiteral(name)
  const labelled = `[@id = (//label[normalize-space() = ${is}]/@for)]`
  const insideLabel = `[ancestor::label[normalize-space(text()) = ${is}]]`
  const fields = [
    labelled,
    insideLabel,
    `[@placeholder = ${is}]`,
    `[@aria-placeholder = ${is}]`
  ]
  return xpath(
    [
      `.//*[@aria-labelledby][id(@aria-labelledby)[normalize-space(text()) = ${is}]]`,
      `.//*[@aria-describedby][id(@aria-describedby)[normalize-space(text()) = ${is}]]`,
      `.//*[@aria-label = ${is}]`,
      ...fields.flatMap((test) => [`.//input${test}`, `.//textarea${test}`]),
      `.//*[not(self::label)][@title = ${is}]`,
      `.//img[@alt = ${is}]`,
      `.//*[not(self::label)][normalize-space(text()) = ${is}]`
    ].join(' | ')
  )
}

/** The XPath WebdriverIO builds for `tag=text` and `tag*=text`: by its rules. */
function byText(match: RegExpExecArray): SelectorQuery {
  const [, tag, prefix, name, attribute, value, anyCase, partial, text] = match
  const conditions = [
    prefix === '.' &&
      `contains(concat(" ", @class, " "), ${xpathLiteral(` ${name} `)})`,
    prefix === '#' && `contains(@id, "${name}")`,
    attribute &&
      (value ? `contains(@${attribute}, "${value}")` : `@${attribute}`)
  ].filter((condition): condition is string => Boolean(condition))
  const folded = (node: string) =>
    anyCase ? `translate(${node}, "${UPPER}", "${LOWER}")` : node
  const is = xpathLiteral(anyCase ? text!.toLowerCase() : text!)
  const element = (...more: string[]) => {
    const all = [...conditions, ...more]
    return `.//${tag || '*'}${all.length ? `[${all.join(' and ')}]` : ''}`
  }
  if (partial) {
    // Any such element inside rules it out, whatever text that one holds: WebdriverIO's own rule.
    return xpath(
      element(`contains(${folded('.')}, ${is})`, `not(${element()})`)
    )
  }
  const own = element(`normalize-space(${folded('text()')}) = ${is}`)
  return xpath(
    `${own} | ${element(`not(${own})`, `normalize-space(${folded('.')}) = ${is}`)}`
  )
}

function webdriverioQuery(selector: string): SelectorQuery {
  const strategy = STRATEGY.exec(selector)
  if (strategy) {
    return byStrategy(strategy[1]!, strategy[2]!)
  }
  if (selector === '..' || selector === '.' || selector.startsWith('*/')) {
    return xpath(selector)
  }
  if (selector.startsWith('>>>')) {
    return unsupported('A replayed page holds no shadow roots')
  }
  if (selector.startsWith('role/') || /^\[role=[A-Za-z]+\]$/.test(selector)) {
    return unsupported('Role selectors cannot be tried on a replayed page')
  }
  if (/^(~|android=|ios=)/.test(selector)) {
    return unsupported('This selector is for native apps')
  }
  if (selector.startsWith('aria/')) {
    return byAriaName(selector.slice('aria/'.length))
  }
  if (selector.startsWith('id=')) {
    return byStrategy('id', selector.slice('id='.length))
  }
  if (selector.startsWith('*=')) {
    return partialLinkText(selector.slice(2))
  }
  if (selector.startsWith('=')) {
    return linkText(selector.slice(1))
  }
  const tag = /^<([0-9a-zA-Z-]+)\s*\/?>$/.exec(selector)
  if (tag) {
    return css(tag[1]!)
  }
  const text =
    selector.length <= MAX_TEXT_FORM_CHARS && TEXT_FORM.exec(selector)
  return text ? byText(text) : css(selector)
}

/** What `selector` asks for, read as `runner` reads it. A trace that names no runner may be anyone's, so it gets WebdriverIO's forms too. */
export function selectorQuery(
  selector: string,
  runner?: TestRunnerId
): SelectorQuery {
  const written = selector.trim()
  if (isXPathLocator(written)) {
    return xpath(written)
  }
  return runner === undefined || locatorDialect(runner).text === 'webdriverio'
    ? webdriverioQuery(written)
    : css(written)
}
