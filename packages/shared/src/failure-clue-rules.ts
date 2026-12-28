import { headerContentType } from './content-type.js'
import {
  FAILURE_CLUE,
  type FailureClue,
  type FailureScene
} from './failure-clue-types.js'
import {
  isErrorTied,
  isPageChange,
  isPendingTied,
  isRequestTied,
  loadingText,
  MISSING,
  pathOf,
  REDIRECT_WITHIN_MS,
  startOf
} from './failure-clue-links.js'
import { locatorSuggestions } from './failure-locators.js'
import { failedLocator } from './failure-values.js'
import {
  isFailedRequest,
  requestStatusKind,
  STATUS_KIND
} from './network-status.js'
import { networkRequestWindow } from './network-window.js'
import type { NetworkRequest, RequestType } from './types.js'

const MAX_QUOTE_CHARS = 160
const MAX_URL_CHARS = 90
const LOADING_ADVICE =
  'Wait longer, or find out why the page was still loading.'
const OTHER_SITE_COST = 30
/** A page still loading for less than this had not stalled; the test was only ahead of it. */
const SLOW_MS = 1000
const PAGE_FILE = /\.(css|js|mjs|json|png|jpe?g|gif|svg|ico|woff2?|ttf|map)$/i
const LATER_STEP_COST = 10
const MAX_LATER_COST = 40
/** What only happened nearby is worth less than the failed step's own words. */
export const BYSTANDER = 48
/** The browser reports these for pages that work. */
const HARMLESS = /ResizeObserver loop/

const APP_REQUESTS: ReadonlySet<RequestType> = new Set([
  'document',
  'script',
  'fetch',
  'xhr'
])

export function oneLine(text: string, max = MAX_QUOTE_CHARS): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`
}

function hostOf(url?: string): string | undefined {
  return url && URL.canParse(url) ? new URL(url).host : undefined
}

/** Domains under which each name is another owner's: a country's `co.uk`, or a host of many apps. */
const SHARED_DOMAIN =
  /\.((co|com|org|net|ac|gov|edu|or|ne|go)\.[a-z]{2}|(github|gitlab)\.io|(vercel|netlify|web)\.app|(pages|fly)\.dev|(herokuapp|onrender)\.com|azurewebsites\.net)$/

function siteOf(url: string): string | undefined {
  const host = hostOf(url)?.replace(/:\d+$/, '')
  return host
    ?.split('.')
    .slice(SHARED_DOMAIN.test(host) ? -3 : -2)
    .join('.')
}

/** The app's own site: its host, or another on the same domain, as an app's API often is. */
export function isOwnSite(url: string, siteUrl?: string): boolean {
  return !siteUrl || siteOf(url) === siteOf(siteUrl)
}

/** A request as a reader knows it: `GET /api/orders`, with its host when that is not the page's own. */
export function requestName(request: NetworkRequest, siteUrl?: string): string {
  const own = hostOf(request.url) === hostOf(siteUrl)
  const parsed = URL.canParse(request.url) ? new URL(request.url) : undefined
  const place = parsed
    ? `${own || !siteUrl ? '' : parsed.host}${parsed.pathname}`
    : request.url
  return `${request.method || 'GET'} ${oneLine(place, MAX_URL_CHARS)}`
}

/** What the test did to the page between a problem and the failure lowers how likely that problem is the cause. */
function laterStepCost(scene: FailureScene, since: number): number {
  const later = scene.before.filter(
    (command) => isPageChange(command) && startOf(command) > since
  ).length
  return Math.min(MAX_LATER_COST, later * LATER_STEP_COST)
}

/** A page answered for good: not a file, and not a step of a redirect. */
export function isPageLoad({ type, url, status = 0 }: NetworkRequest): boolean {
  return (
    type === 'document' &&
    !PAGE_FILE.test(pathOf(url)) &&
    (status < 300 || status >= 400)
  )
}

/** Where the page went right after a request failed, when it went somewhere else. */
function pageAfter(
  scene: FailureScene,
  request: NetworkRequest
): string | undefined {
  const at = networkRequestWindow(request).start
  const next = scene.requests.find((other) => {
    const { start } = networkRequestWindow(other)
    return (
      other.type === 'document' &&
      !isFailedRequest(other) &&
      !PAGE_FILE.test(pathOf(other.url)) &&
      start > at &&
      start - at < REDIRECT_WITHIN_MS
    )
  })
  return next && request.type !== 'document' ? pathOf(next.url) : undefined
}

/** A request's type by what was asked for: a refused script is recorded without one, and a missing file answered with a page as a document. One dropped as the page moved on was not refused. */
function requestType(scene: FailureScene, request: NetworkRequest): string {
  const path = pathOf(request.url)
  if (request.type === 'document' && PAGE_FILE.test(path)) {
    return /\.m?js$/i.test(path)
      ? 'script'
      : /\.json$/i.test(path)
        ? 'fetch'
        : 'other'
  }
  return request.type === 'other' &&
    /\.m?js$/i.test(path) &&
    !pageAfter(scene, request)
    ? 'script'
    : request.type
}

/** A fetch dropped by the page that sent it, as a search box does with each letter typed. */
function isCancelled(request: NetworkRequest, type: string): boolean {
  return (
    type !== 'script' &&
    type !== 'document' &&
    /(ERR|BINDING)_ABORTED/.test(`${request.error} ${request.statusText}`)
  )
}

function requestWeight(scene: FailureScene, request: NetworkRequest): number {
  const { status = 0 } = request
  const type = requestType(scene, request)
  const own = isOwnSite(request.url, scene.siteUrl)
  const refusedAsExpected =
    scene.expectsProblem && status >= 400 && status < 500
  if (refusedAsExpected || isCancelled(request, type)) {
    return 0
  }
  // An analytics beacon the network refused is the usual failure off the app's own site.
  if (
    !APP_REQUESTS.has(type as RequestType) ||
    (!own && !status && type !== 'script')
  ) {
    return 0
  }
  const tied = isRequestTied(
    scene,
    request,
    type,
    pageAfter(scene, request) !== undefined
  )
  const weight =
    (status >= 500 || !status ? 88 : 84) - (own ? 0 : OTHER_SITE_COST)
  return (
    (tied ? weight : BYSTANDER) -
    laterStepCost(scene, networkRequestWindow(request).end)
  )
}

function answerOf(request: NetworkRequest): string {
  return request.status
    ? `answered ${request.status}`
    : `failed: ${request.error || request.statusText || 'no response'}`
}

function failedRequestClue(
  scene: FailureScene,
  request: NetworkRequest
): FailureClue {
  const moved = pageAfter(scene, request)
  const body = request.responseBody && oneLine(request.responseBody)
  const detail = [
    body && !body.startsWith('<') ? body : '',
    moved ? `The page then went to ${moved}.` : ''
  ]
    .filter(Boolean)
    .join(' ')
  return {
    kind: FAILURE_CLUE.FAILED_REQUEST,
    weight: requestWeight(scene, request),
    headline: `${requestName(request, scene.siteUrl)} ${answerOf(request)}`,
    ...(detail ? { detail } : {}),
    requestId: request.id
  }
}

/** A request that failed only after the step did explains nothing about it: it was still open then. */
const hadFailed = (scene: FailureScene, request: NetworkRequest): boolean =>
  isFailedRequest(request) &&
  networkRequestWindow(request).end <= scene.failedAt

/** Failed requests, the page's own load first; past the second they are one outage, so they are counted rather than listed. */
export function failedRequestClues(scene: FailureScene): FailureClue[] {
  const isPage = (request: NetworkRequest) =>
    request.type === 'document' && !PAGE_FILE.test(pathOf(request.url))
  const failed = scene.requests
    .filter(
      (request) =>
        hadFailed(scene, request) && requestWeight(scene, request) > 0
    )
    .sort(
      (a, b) =>
        requestWeight(scene, b) - requestWeight(scene, a) ||
        Number(isPage(b)) - Number(isPage(a))
    )
  if (failed.length <= 2) {
    return failed.map((request) => failedRequestClue(scene, request))
  }
  const clue = failedRequestClue(scene, failed[0])
  const others = `${failed.length - 1} other requests failed too.`
  return [{ ...clue, detail: [clue.detail, others].filter(Boolean).join(' ') }]
}

/** A page load waits for its own files, whatever an event the browser sent late says. */
function loadedWithPage(scene: FailureScene, request: NetworkRequest): boolean {
  return (
    (request.type === 'script' || request.type === 'document') &&
    networkRequestWindow(request).start < (scene.loadedAt ?? 0)
  )
}

/** An event stream stays open for good: its status is its answer. */
function isUnanswered(scene: FailureScene, request: NetworkRequest): boolean {
  if (request.endTime === undefined) {
    return requestStatusKind(request) === STATUS_KIND.PENDING
  }
  const type =
    request.response?.mimeType || headerContentType(request.responseHeaders)
  return (
    networkRequestWindow(request).end > scene.failedAt &&
    !/event-stream/i.test(type ?? '')
  )
}

/** A page that asks the same address again and again is polling, and its last request is always open. */
function isPoll(scene: FailureScene, request: NetworkRequest): boolean {
  const place = pathOf(request.url)
  return scene.requests.some(
    (other) =>
      other !== request &&
      other.status &&
      other.method === request.method &&
      pathOf(other.url) === place
  )
}

export function pendingRequestClues(scene: FailureScene): FailureClue[] {
  return scene.requests
    .filter(
      (request) =>
        APP_REQUESTS.has(request.type as RequestType) &&
        isOwnSite(request.url, scene.siteUrl) &&
        !hadFailed(scene, request) &&
        !loadedWithPage(scene, request) &&
        isUnanswered(scene, request)
    )
    .map((request) => {
      const { start } = networkRequestWindow(request)
      const waited = scene.failedAt - start
      const weight = waited < SLOW_MS || isPoll(scene, request) ? 55 : 80
      return {
        kind: FAILURE_CLUE.PENDING_REQUEST,
        weight:
          (isPendingTied(scene, start) ? weight : BYSTANDER) -
          laterStepCost(scene, start),
        headline: `${requestName(request, scene.siteUrl)} had not answered when the test failed`,
        detail: `Sent ${seconds(waited)} earlier.`,
        advice:
          'Find out why the request is slow, or wait longer than it takes.',
        requestId: request.id
      }
    })
}

const UNCAUGHT = /^(Uncaught |Unhandled |[A-Z]\w*(Error|Exception)\b)/

export function pageErrorClues(scene: FailureScene): FailureClue[] {
  return scene.pageErrors.flatMap((log) => {
    const text = oneLine(
      log.args
        .map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg)))
        .join(' ')
    )
    const thrown = UNCAUGHT.test(text)
    const tied = thrown && isErrorTied(scene, log.timestamp)
    if (HARMLESS.test(text)) {
      return []
    }
    return {
      kind: FAILURE_CLUE.PAGE_ERROR,
      weight:
        (tied ? 82 : thrown ? BYSTANDER : 45) -
        laterStepCost(scene, log.timestamp),
      headline: thrown
        ? `The page threw ${text}`
        : `The page logged an error: ${text}`,
      loggedAt: log.timestamp
    }
  })
}

interface MessageRule {
  test: RegExp
  clue: (scene: FailureScene, match: RegExpExecArray) => FailureClue
}

function targetOf({ failed }: FailureScene): string {
  return oneLine(failedLocator(failed) ?? 'the element', 80)
}

/** For a failure whose own rule does not already say the page was still loading. */
export function loadingClues(scene: FailureScene): FailureClue[] {
  const loading = loadingText(scene)
  return loading
    ? [
        {
          kind: FAILURE_CLUE.READ_TOO_EARLY,
          weight: 60,
          headline: `The page still said "${loading}" when the test failed`,
          advice: LOADING_ADVICE
        }
      ]
    : []
}

function onPage({ pageUrl }: FailureScene): string {
  return pageUrl ? ` on ${pathOf(pageUrl)}` : ''
}

const tagOf = (html: string) =>
  oneLine(html.replace(/ (data-wdio-ref|href)="[^"]*"/g, ''))

/** The browser names the element it meant to click, for one found by link text, which no selector says. */
function interceptedTarget(scene: FailureScene): string {
  const clicked = /Element (<[^>\n]{1,300}>)/.exec(scene.message)
  return failedLocator(scene.failed) || !clicked
    ? targetOf(scene)
    : tagOf(clicked[1])
}

const NOTHING_THERE = /CONNECTION|NAME_NOT|ADDRESS|TIMED_OUT|dnsNotFound/i

const TYPING = /value|sendkeys|send_keys|clear|fill/i

const MESSAGE_RULES: readonly MessageRule[] = [
  {
    test: /invalid session id|session deleted (because|as) |disconnected: |target window already closed|no such window|tab crashed|page crash/i,
    clue: () => ({
      kind: FAILURE_CLUE.BROWSER_GONE,
      weight: 100,
      headline: 'The browser or its window was gone before this step ran'
    })
  },
  {
    test: /net::(ERR_\w+)|about:neterror\?e=(\w+)/,
    clue: (_scene, match) => ({
      kind: FAILURE_CLUE.NAVIGATION_FAILED,
      weight: 96,
      headline: `The page did not load: ${match[1] ?? match[2]}`,
      ...(NOTHING_THERE.test(match[0])
        ? { advice: 'Check that the app is running at this address.' }
        : {})
    })
  },
  {
    test: /Other element would receive the click: (<[^>]{1,300}>)|another element (<[^>]{1,300}>) obscures it/i,
    clue: (scene, match) => ({
      kind: FAILURE_CLUE.INTERCEPTED,
      weight: 95,
      headline: `${tagOf(match[1] ?? match[2])} covers ${interceptedTarget(scene)}, so the click could not reach it`,
      advice:
        'Close the covering element, or wait for it to go, before the click.'
    })
  },
  {
    test: /^strict mode violation: .+ resolved to (\d+) elements/m,
    clue: (scene, match) => ({
      kind: FAILURE_CLUE.AMBIGUOUS_LOCATOR,
      weight: 92,
      headline: `${targetOf(scene)} matched ${match[1]} elements${onPage(scene)}, and the step needs exactly one`,
      advice: 'Narrow the locator to one element, or use $$ to work with all.',
      matched: failedLocator(scene.failed)
    })
  },
  {
    test: /stale element|StaleElementReference/i,
    clue: (scene) => ({
      kind: FAILURE_CLUE.STALE_ELEMENT,
      weight: 90,
      headline: `The page replaced ${targetOf(scene)} after the test had found it`,
      advice: 'Find the element again after the page updates.'
    })
  },
  {
    test: /not (become )?interactable|ElementNotInteractable|ElementNotVisible/i,
    clue: (scene) => ({
      kind: FAILURE_CLUE.HIDDEN_ELEMENT,
      weight: 76,
      headline: `${targetOf(scene)} is in the page but hidden${TYPING.test(scene.failed.command) ? ', disabled' : ''} or without a size`,
      advice: 'Wait for the element to be displayed before using it.'
    })
  },
  {
    test: /invalid element state|InvalidElementState|may not be manipulated/i,
    clue: (scene) => ({
      kind: FAILURE_CLUE.DISABLED_ELEMENT,
      weight: 76,
      headline: `${targetOf(scene)} is disabled or read-only`,
      advice: 'Wait for the element to be enabled before using it.'
    })
  },
  {
    test: /Option with (\w+) "([^"\n]{1,200})" not found|(?:Cannot locate option|Could not locate element) with (value|text|visible text|index):? ([^\n]{1,200}?)(?=; For documentation|\n|$)/,
    clue: (scene, match) => ({
      kind: FAILURE_CLUE.MISSING_ELEMENT,
      weight: 78,
      headline: `${scene.failed.selector ?? 'The list'} has no option with ${match[1] ?? match[3]} "${oneLine(match[2] ?? match[4], 80)}"`
    })
  },
  {
    test: MISSING,
    clue: (scene, match) => {
      const suggestions = locatorSuggestions(scene.failed, scene.before)
      const loading = loadingText(scene)
      const waited = /displayed|visib|^timed out waiting for/i.test(match[0])
      return {
        kind: FAILURE_CLUE.MISSING_ELEMENT,
        weight: 70,
        headline: waited
          ? `${targetOf(scene)} was never displayed${onPage(scene)}`
          : `Nothing matched ${targetOf(scene)}${onPage(scene)}`,
        ...(loading
          ? {
              detail: `The page still said "${loading}" when the test failed.`,
              advice: LOADING_ADVICE
            }
          : {}),
        ...(suggestions.length ? { suggestions } : {})
      }
    }
  }
]

/** What the driver's own error says happened to the element or the page. */
export function messageClues(scene: FailureScene): FailureClue[] {
  for (const rule of MESSAGE_RULES) {
    const match = rule.test.exec(scene.message)
    if (match) {
      return [rule.clue(scene, match)]
    }
  }
  return []
}
