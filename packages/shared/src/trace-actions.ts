// The trace action vocabulary: maps runner-native command names to the trace
// class/method pair. Single source of truth for both the exporter (core, forward
// lookup) and the reader (backend, reverse lookup) so the two cannot drift.

export interface TraceAction {
  class: string
  method: string
}

/** Whether an action is a wait: every runner's waits map onto a `waitFor*` method. */
export function isWaitAction(action: TraceAction | null | undefined): boolean {
  return action?.method.startsWith('waitFor') ?? false
}

/** Trace action class assertion commands map to. */
export const ASSERT_ACTION_CLASS = 'Assert'

/** node:assert methods the core assert patcher wraps; the reader derives its
 *  `Assert.<m>` → `assert.<m>` reverse entries from the same list. */
export const TRACKED_ASSERT_METHODS = [
  'equal',
  'strictEqual',
  'deepEqual',
  'deepStrictEqual',
  'notEqual',
  'notStrictEqual',
  'notDeepEqual',
  'notDeepStrictEqual',
  'ok',
  'fail',
  'throws',
  'doesNotThrow',
  'rejects',
  'doesNotReject',
  'match',
  'doesNotMatch'
] as const

// assert.<m> (node:assert, chai's assert), verify.<m> (nightwatch soft variants)
// and expect.<m> (matchers) all render as Assert. An expect row keeps the
// modifiers it was called through (`expect.not.toBe`, `expect.resolves.toBe`),
// so a negated assertion never reads as its opposite; the method is the last part.
const ASSERT_COMMAND_RE =
  /^(?:(?:assert|verify)\.|expect\.(?:(?:resolves|rejects)\.)?(?:not\.)?)(\w+)$/

export function mapAssertCommand(command: string): TraceAction | null {
  const match = ASSERT_COMMAND_RE.exec(command)
  return match ? { class: ASSERT_ACTION_CLASS, method: match[1] } : null
}

export type ActionEffect = 'changes' | 'reads'

export const METHOD_EFFECT = {
  navigate: 'changes',
  goBack: 'changes',
  goForward: 'changes',
  reload: 'changes',
  goto: 'changes',
  click: 'changes',
  dblclick: 'changes',
  fill: 'changes',
  selectOption: 'changes',
  hover: 'changes',
  scrollIntoViewIfNeeded: 'changes',
  dragTo: 'changes',
  clear: 'changes',
  submit: 'changes',
  press: 'changes',
  evaluate: 'changes',
  tap: 'changes',
  switchToWindow: 'changes',
  getText: 'reads',
  getValue: 'reads',
  getAttribute: 'reads',
  getProperty: 'reads',
  getCSSProperty: 'reads',
  getTagName: 'reads',
  getLocation: 'reads',
  getSize: 'reads',
  getRect: 'reads',
  isDisplayed: 'reads',
  isExisting: 'reads',
  isEnabled: 'reads',
  isSelected: 'reads',
  isClickable: 'reads',
  isFocused: 'reads',
  waitForDisplayed: 'reads',
  waitForHidden: 'reads',
  waitForExist: 'reads',
  waitForNotExist: 'reads',
  waitForEnabled: 'reads',
  waitForClickable: 'reads',
  waitForFunction: 'reads',
  getTitle: 'reads',
  getUrl: 'reads',
  getPageSource: 'reads'
} as const satisfies Record<string, ActionEffect>

export const ACTION_MAP: Record<
  string,
  TraceAction & { method: keyof typeof METHOD_EFFECT }
> = {
  // WDIO browser-level
  url: { class: 'Page', method: 'navigate' },
  navigateTo: { class: 'Page', method: 'navigate' },
  back: { class: 'Page', method: 'goBack' },
  forward: { class: 'Page', method: 'goForward' },
  refresh: { class: 'Page', method: 'reload' },
  newWindow: { class: 'Page', method: 'goto' },
  // Selenium WebDriver navigation (driver.get, driver.navigate().to/back/forward/refresh)
  get: { class: 'Page', method: 'navigate' },
  to: { class: 'Page', method: 'navigate' },
  // WDIO element-level
  click: { class: 'Element', method: 'click' },
  doubleClick: { class: 'Element', method: 'dblclick' },
  setValue: { class: 'Element', method: 'fill' },
  addValue: { class: 'Element', method: 'fill' },
  selectByVisibleText: { class: 'Element', method: 'selectOption' },
  moveTo: { class: 'Element', method: 'hover' },
  scrollIntoView: { class: 'Element', method: 'scrollIntoViewIfNeeded' },
  dragAndDrop: { class: 'Element', method: 'dragTo' },
  // Selenium WebElement actions
  sendKeys: { class: 'Element', method: 'fill' },
  clear: { class: 'Element', method: 'clear' },
  submit: { class: 'Element', method: 'submit' },
  // Cross-runner
  keys: { class: 'Keyboard', method: 'press' },
  execute: { class: 'Page', method: 'evaluate' },
  executeAsync: { class: 'Page', method: 'evaluate' },
  switchToFrame: { class: 'Frame', method: 'goto' },
  touchAction: { class: 'Element', method: 'tap' },
  // WDIO element reads — surfaced so query steps appear in the timeline the way
  // locator queries do in standard trace viewers. Adapters already capture
  // these; only the export allow-list kept them out.
  getText: { class: 'Element', method: 'getText' },
  getValue: { class: 'Element', method: 'getValue' },
  getAttribute: { class: 'Element', method: 'getAttribute' },
  getProperty: { class: 'Element', method: 'getProperty' },
  getCSSProperty: { class: 'Element', method: 'getCSSProperty' },
  getTagName: { class: 'Element', method: 'getTagName' },
  getLocation: { class: 'Element', method: 'getLocation' },
  getSize: { class: 'Element', method: 'getSize' },
  isDisplayed: { class: 'Element', method: 'isDisplayed' },
  isExisting: { class: 'Element', method: 'isExisting' },
  isEnabled: { class: 'Element', method: 'isEnabled' },
  isSelected: { class: 'Element', method: 'isSelected' },
  isClickable: { class: 'Element', method: 'isClickable' },
  isFocused: { class: 'Element', method: 'isFocused' },
  // Explicit user-facing waits (not the internal polling loops behind them).
  waitForDisplayed: { class: 'Element', method: 'waitForDisplayed' },
  waitForExist: { class: 'Element', method: 'waitForExist' },
  waitForEnabled: { class: 'Element', method: 'waitForEnabled' },
  waitForClickable: { class: 'Element', method: 'waitForClickable' },
  waitUntil: { class: 'Browser', method: 'waitForFunction' },
  // Nightwatch's wait family, normalized onto the WDIO names above. These are
  // written by the user and are the commands a Nightwatch test most often fails
  // on, so leaving them out of the allow-list meant the failing step produced no
  // row at all — and with no row, its error had nowhere to attach and neither the
  // action list nor the Errors tab showed the failure.
  waitForElementVisible: { class: 'Element', method: 'waitForDisplayed' },
  waitForElementNotVisible: { class: 'Element', method: 'waitForHidden' },
  waitForElementPresent: { class: 'Element', method: 'waitForExist' },
  waitForElementNotPresent: { class: 'Element', method: 'waitForNotExist' },
  // A Selenium wait on an element locator (`until.elementLocated`, `presence_of_element_located`), named by its adapter.
  waitForElementLocated: { class: 'Element', method: 'waitForExist' },
  // WDIO page/browser reads
  getTitle: { class: 'Page', method: 'getTitle' },
  getUrl: { class: 'Page', method: 'getUrl' },
  getPageSource: { class: 'Page', method: 'getPageSource' },
  // Selenium read aliases — normalized onto the WDIO names above so both runners
  // read identically. getText/getAttribute/getTagName/isDisplayed/isEnabled/
  // isSelected share the command name across runners and need no alias.
  getCssValue: { class: 'Element', method: 'getCSSProperty' },
  getRect: { class: 'Element', method: 'getRect' },
  getCurrentUrl: { class: 'Page', method: 'getUrl' },
  // A Selenium wait on any condition other than an element locator.
  wait: { class: 'Browser', method: 'waitForFunction' },
  // Raw W3C protocol names. The JS adapters wrap a client library and report
  // its method names, but an adapter that patches the protocol chokepoint —
  // the Python one, and any future language binding — reports what WebDriver
  // itself calls the command. Unmapped commands are dropped from a trace
  // outright (`trace-action-events.ts` skips them), so without these a Python
  // run exported 7 actions where the live dashboard had shown ~60: `get`,
  // `getCurrentUrl` and `getTitle` survived only because those three names
  // happen to be shared with the vocabulary above.
  //
  // `findElement`/`findElements` are deliberately absent, matching the JS
  // adapters: locating an element is plumbing for the action that follows, not
  // an action a reader wants a row for. So is `w3cExecuteScript`: selenium
  // implements `is_displayed()` and the expected-condition waits by running its
  // own JS atoms through it, so mapping it filled the trace with
  // `Page.evaluate("/* isDisplayed */ …")` rows the test never wrote. The JS
  // Selenium adapter's `executeScript` is unmapped for the same reason, and a
  // user's own `execute_script` is the cost both pay.
  clickElement: { class: 'Element', method: 'click' },
  sendKeysToElement: { class: 'Element', method: 'fill' },
  clearElement: { class: 'Element', method: 'clear' },
  getElementText: { class: 'Element', method: 'getText' },
  getElementAttribute: { class: 'Element', method: 'getAttribute' },
  getElementProperty: { class: 'Element', method: 'getProperty' },
  getElementValueOfCssProperty: { class: 'Element', method: 'getCSSProperty' },
  getElementTagName: { class: 'Element', method: 'getTagName' },
  getElementRect: { class: 'Element', method: 'getRect' },
  isElementEnabled: { class: 'Element', method: 'isEnabled' },
  isElementSelected: { class: 'Element', method: 'isSelected' },
  goBack: { class: 'Page', method: 'goBack' },
  goForward: { class: 'Page', method: 'goForward' },
  switchToWindow: { class: 'Page', method: 'switchToWindow' },
  switchToParentFrame: { class: 'Frame', method: 'goto' }
}

/** The first command mapped to each `Class.method`: the name every adapter's row for that action goes by. */
export const COMMAND_BY_ACTION: Record<string, string> = {}
for (const [command, action] of Object.entries(ACTION_MAP)) {
  COMMAND_BY_ACTION[`${action.class}.${action.method}`] ??= command
}

/** Trace methods (ACTION_MAP values) that act at a point on the page — the
 *  exporter emits a hit `point` for these so the player can mark where the
 *  action landed. `fill` is included (typing focuses the element first). */
export const POINTABLE_METHODS: ReadonlySet<string> = new Set([
  'click',
  'dblclick',
  'hover',
  'tap',
  'dragTo',
  'scrollIntoViewIfNeeded',
  'selectOption',
  'fill'
])

/** Runner command names (native or trace method) that type into an element —
 *  drives the timeline's keyboard glyph vs the pointer glyph. */
const KEYBOARD_COMMANDS: ReadonlySet<string> = new Set([
  'setValue',
  'sendKeys',
  'addValue',
  'clearValue',
  'clear',
  'keys',
  'fill',
  'press'
])

export function isKeyboardCommand(command: string): boolean {
  return KEYBOARD_COMMANDS.has(command)
}

/** Where a command that types text types it, as its trace method says: into the element it names (`fill`), or wherever focus is (`press`); undefined for one that types nothing. A trace's rows carry these names, since the reader names each action by the first command mapped to it. */
export function typingTargetOf(
  command: string
): 'element' | 'focus' | undefined {
  const method = Object.prototype.hasOwnProperty.call(ACTION_MAP, command)
    ? ACTION_MAP[command]!.method
    : undefined
  return method === 'fill'
    ? 'element'
    : method === 'press'
      ? 'focus'
      : undefined
}

/** Input commands the trace vocabulary deliberately doesn't name: Nightwatch's
 *  low-level mouse and value API, and the WebDriver protocol commands WDIO runs
 *  its own hooks for inside `click`/`setValue`, so a nested one must stay input.
 *  Listed because a command that dispatches unrecognized lets a poll race it. */
const UNMAPPED_INPUT_COMMANDS: ReadonlySet<string> = new Set([
  'moveToElement',
  'mouseButtonClick',
  'mouseButtonDown',
  'mouseButtonUp',
  'rightClick',
  'submitForm',
  'updateValue',
  'setPassword',
  'clickAndHold',
  'releaseMouseButton',
  'elementClick',
  'elementSendKeys',
  'elementClear',
  'performActions',
  'releaseActions'
])

/**
 * Whether a runner command makes the driver dispatch trusted input into the
 * page. Derived from the vocabulary above rather than declared as a second list:
 * a command qualifies when it types (`isKeyboardCommand`) or when its trace
 * method acts at a point (`POINTABLE_METHODS`). A command wrongly classified as
 * non-dispatching is the costly direction: it leaves the screencast poll racing
 * the dispatch, so the unmapped input commands above are named explicitly.
 */
export function isInputDispatchingCommand(command: string): boolean {
  if (isKeyboardCommand(command) || UNMAPPED_INPUT_COMMANDS.has(command)) {
    return true
  }
  const action = ACTION_MAP[command]
  return action !== undefined && POINTABLE_METHODS.has(action.method)
}

/** Driver lookups and reads that never change the page and have no ACTION_MAP
 *  entry; the ACTION_MAP reads are covered by METHOD_EFFECT in `skipsCapture`. */
export const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  'findElement',
  'findElements',
  'findChildElement',
  'findChildElements',
  '$',
  '$$',
  'findElementFromShadowRoot',
  'findElementsFromShadowRoot',
  'getElementShadowRoot',
  'getActiveElement',
  'getWindowHandle',
  'getWindowHandles',
  'getAllWindowHandles',
  'getCurrentContextHandle',
  'getContextHandles',
  'getCookies',
  'getAllCookies',
  'getCookie',
  'getCredentials',
  'getDownloadableFiles',
  'getWindowRect',
  'getLog',
  'getAvailableLogTypes',
  'getAlertText',
  'getTimeouts',
  'getScreenOrientation',
  'status',
  'takeScreenshot',
  'screenshot',
  'elementScreenshot',
  'printPage',
  'getHTML',
  'getComputedRole',
  'getComputedLabel',
  'getElementAriaLabel',
  'getElementAriaRole',
  'getShadowRoot',
  'w3cGetActiveElement',
  'w3cGetAlertText',
  'w3cGetCurrentWindowHandle',
  'w3cGetWindowHandles',
  'getNetworkConnection',
  'isVisible',
  'isPresent',
  'title',
  'source',
  'getCssProperty',
  'getElementSize',
  'getAriaRole',
  'getAccessibleName',
  'getFirstElementChild',
  'getLastElementChild',
  'getNextSibling',
  'getPreviousSibling',
  'hasDescendants',
  'element',
  'elements',
  'windowHandle',
  'windowHandles',
  'getWindowSize',
  'getWindowPosition',
  'getLogTypes',
  'isLogAvailable',
  'getDomAttribute',
  'getId',
  'getCapabilities',
  'getSession',
  'isElementDisplayed',
  'getContexts',
  'getCurrentContext',
  'getCurrentActivity',
  'getCurrentPackage',
  'isKeyboardShown',
  'isLocked',
  'queryAppState',
  'isAppInstalled',
  'getSettings',
  'getStatus',
  // The BiDi reads a WebdriverIO command is made of, each with hooks of its own.
  'getElement',
  'getElements',
  'browsingContextCaptureScreenshot',
  'browsingContextGetTree',
  'browsingContextLocateNodes',
  'networkGetData',
  'scriptGetRealms',
  'storageGetCookies'
])

/** Whether a command is known not to change the page, so its capture can be
 *  skipped. Deny-list by design: an unlisted command still captures. */
export function skipsCapture(command: string): boolean {
  if (READ_ONLY_COMMANDS.has(command) || mapAssertCommand(command) !== null) {
    return true
  }
  if (!Object.prototype.hasOwnProperty.call(ACTION_MAP, command)) {
    return false
  }
  return METHOD_EFFECT[ACTION_MAP[command].method] === 'reads'
}
