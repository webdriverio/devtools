import { commonCommand, isWaitCommand } from '@wdio/devtools-shared'

export type ActionCategory =
  'navigation' | 'input' | 'assertion' | 'query' | 'other'

const NAVIGATION = new Set([
  'url',
  'navigateTo',
  'back',
  'forward',
  'refresh',
  'reloadSession',
  'newWindow',
  'switchWindow',
  'switchToWindow',
  'closeWindow',
  'switchToFrame',
  'switchToParentFrame'
])

const INPUT = new Set([
  'click',
  'doubleClick',
  'setValue',
  'addValue',
  'clearValue',
  'clear',
  'submit',
  'selectByAttribute',
  'selectByIndex',
  'selectByVisibleText',
  'dragAndDrop',
  'scrollIntoView',
  'moveTo',
  'keys',
  'touchAction',
  'uploadFile',
  'setWindowSize'
])

const ASSERTION = new Set([
  'isExisting',
  'isDisplayed',
  'isDisplayedInViewport',
  'isVisible',
  'isEnabled',
  'isSelected',
  'isClickable',
  'isFocused'
])

const QUERY = new Set([
  '$',
  '$$',
  'getText',
  'getAttribute',
  'getValue',
  'getProperty',
  'getCSSProperty',
  'getHTML',
  'getTagName',
  'getSize',
  'getLocation',
  'getRect',
  'getTitle',
  'getUrl',
  'getPageSource',
  'custom$',
  'react$',
  'shadow$',
  'findElement',
  'findElements',
  'findChildElement',
  'findChildElements'
])

/** assert.* (node:assert), expect.* (expect-webdriverio), verify.* (Nightwatch)
 *  — assertion rows across every framework, so they get the check icon + green
 *  like the WDIO state matchers above instead of the generic fallback. */
const ASSERTION_PREFIX_RE = /^(?:assert|expect|verify)\./

/** Group a command by intent so the timeline can colour it consistently. */
export function commandCategory(name: string): ActionCategory {
  const command = commonCommand(name)
  if (NAVIGATION.has(command)) {
    return 'navigation'
  }
  if (INPUT.has(command)) {
    return 'input'
  }
  // Every adapter's wait names, Selenium's and Python's `wait` and `waitForElementLocated` included.
  if (
    ASSERTION.has(command) ||
    ASSERTION_PREFIX_RE.test(command) ||
    isWaitCommand(command)
  ) {
    return 'assertion'
  }
  if (QUERY.has(command)) {
    return 'query'
  }
  return 'other'
}

export type ActionIcon =
  | 'navigate'
  | 'reload'
  | 'select'
  | 'type'
  | 'click'
  | 'assert'
  | 'read'
  | 'execute'

const RELOAD = new Set(['reloadSession', 'refresh'])
const SELECT = new Set([
  '$',
  '$$',
  'custom$',
  'react$',
  'shadow$',
  'findElement',
  'findElements',
  'findChildElement',
  'findChildElements'
])
const TYPE = new Set(['setValue', 'addValue', 'clearValue', 'clear', 'keys'])

export function commandIcon(name: string): ActionIcon {
  const command = commonCommand(name)
  if (RELOAD.has(command)) {
    return 'reload'
  }
  if (NAVIGATION.has(command)) {
    return 'navigate'
  }
  if (SELECT.has(command)) {
    return 'select'
  }
  if (TYPE.has(command)) {
    return 'type'
  }
  if (INPUT.has(command)) {
    return 'click'
  }
  // Every adapter's wait names, Selenium's and Python's `wait` and `waitForElementLocated` included.
  if (
    ASSERTION.has(command) ||
    ASSERTION_PREFIX_RE.test(command) ||
    isWaitCommand(command)
  ) {
    return 'assert'
  }
  if (QUERY.has(command)) {
    return 'read'
  }
  return 'execute'
}
