import {
  collapsedText,
  indexDom,
  type DomIndex
} from '@wdio/devtools-trace/dom-index'
import { domLocator } from '@wdio/devtools-trace/dom-locator'
import { matchDom } from '@wdio/devtools-trace/dom-match'
import { ReplayedPage } from '@wdio/devtools-trace/replayed-page'
import type {
  DomElement,
  DomNode
} from '@wdio/devtools-trace/trace-reader-types'
import { REDACTED_SECRET, type TracePlayerData } from '@wdio/devtools-shared'
import { actionByCallId, orderedActions } from './actions.js'
import { fitted, itemBudgetBeside, pageWith, queryBudgetOf } from './budget.js'
import {
  MAX_SNAPSHOT_HEADER_CHARS,
  MAX_SNAPSHOT_LINE_CHARS,
  MAX_TITLE_CHARS,
  PAGE_SCOPE
} from './constants.js'
import { traceStateOf, type TraceState } from './open-trace.js'
import { matchedText } from './returned-text.js'
import { pageText } from './trace-snapshot.js'
import type {
  OrderedAction,
  PageRequest,
  SelectorHit,
  TraceHandle,
  TraceSelectorTest
} from './types.js'

/** Whether a record belongs to the page `action` left behind, which lasts until the next action that did not run inside it: what the player shows for it. */
function leftBy(
  action: OrderedAction,
  data: TracePlayerData
): (timestamp: number) => boolean {
  const actions = orderedActions(data)
  const end = action.command.timestamp
  const next =
    actions
      .slice(actions.findIndex(({ callId }) => callId === action.callId) + 1)
      .map(({ command }) => command.startTime ?? command.timestamp)
      .find((start) => start >= end) ?? Infinity
  // A document is stamped with the end of the action that opened it, which is often the start of the next one.
  return (timestamp) => timestamp <= end || timestamp < next
}

const NAMING_ATTRIBUTES = new Set(['class', 'for', 'id', 'name', 'type'])
/** A word a developer names a field by. */
const PLAIN_NAME = /^[a-z_-]+$/i

/** An attribute's value as a result may show it. A typed password can be the word a field is named by, so a plain word that `asked`, the selector's words, holds whole stays one it can find, unless the caller's own patterns name it. */
function maskedAttribute(
  state: TraceState,
  name: string,
  value: string,
  asked: ReadonlySet<string>
): string {
  const masked = matchedText(state, value)
  if (masked === value || !NAMING_ATTRIBUTES.has(name)) {
    return masked
  }
  const words = value
    .split(/\s+/)
    .filter(
      (word) =>
        asked.has(word) &&
        PLAIN_NAME.test(word) &&
        matchedText(state, word) !== word &&
        !state.redactor?.named(word)
    )
  return words.includes(value) ? value : [masked, ...words].join(' ')
}

/** The page as a result may show it, so that a selector cannot find out a value the results mask; undefined when it is too large to tell. */
function maskedPage(
  state: TraceState,
  root: DomElement,
  selector: string
): DomElement | undefined {
  const { redactor } = state
  if (!redactor) {
    return root
  }
  const texts: string[] = []
  const runs: { from: number; to: number }[] = []
  const collect = (node: DomNode): void => {
    if (typeof node === 'string') {
      texts.push(node)
      return
    }
    const from = texts.length
    node.children.forEach(collect)
    const last = runs[runs.length - 1]
    const to = texts.length
    if (to - from > 1 && !(last?.from === from && last.to === to)) {
      runs.push({ from, to })
    }
  }
  collect(root)
  // Masked as one text: an element inside a value would otherwise split it into parts nothing recognises.
  const pieces = redactor.pieces(texts, runs)
  if (!pieces) {
    return undefined
  }
  const masked = pieces[Symbol.iterator]()
  const asked = new Set(selector.split(/[^\w-]+/))
  const shown = (element: DomElement): DomElement => ({
    tag: element.tag,
    attributes: Object.fromEntries(
      Object.entries(element.attributes).map(([name, value]) => [
        name,
        maskedAttribute(state, name, value, asked)
      ])
    ),
    children: element.children.map((node) =>
      typeof node === 'string' ? masked.next().value! : shown(node)
    )
  })
  return shown(root)
}

function pageAt({ data }: TraceState, action: OrderedAction) {
  const page = new ReplayedPage()
  const isLeft = leftBy(action, data)
  for (const mutation of data.trace.mutations) {
    if (!isLeft(mutation.timestamp)) {
      break
    }
    page.apply(mutation)
  }
  return page.document()
}

function hitFor(
  state: TraceState,
  index: DomIndex,
  element: DomElement,
  budget: number
): SelectorHit {
  const text = collapsedText(index.textOf(element))
  const locator = domLocator(index, element)
  // One built from the element's place can fit its twin in another list too.
  const found = matchDom(index, locator)
  const isAlone =
    'elements' in found &&
    found.elements.length === 1 &&
    found.elements[0] === element
  const shown = (maxChars: number) => pageText(state, locator, maxChars)
  // A locator cut or masked finds nothing.
  const isWhole = (maxChars: number) =>
    shown(maxChars) === locator && !locator.includes(REDACTED_SECRET)
  return fitted(
    (maxChars) => ({
      tag: pageText(state, element.tag, maxChars),
      ...(text
        ? { text: pageText(state, text, Math.min(MAX_TITLE_CHARS, maxChars)) }
        : {}),
      ...(isAlone && isWhole(maxChars) ? { locator } : {})
    }),
    MAX_SNAPSHOT_LINE_CHARS,
    budget
  )
}

interface Tried {
  state: TraceState
  index: DomIndex
  callId: string
  selector: string
  url?: string
}

function pageOfHits(
  { state, index, callId, selector, url }: Tried,
  elements: readonly DomElement[],
  request: PageRequest
): TraceSelectorTest {
  const extra = fitted(
    (maxChars) => ({
      callId,
      ...(url === undefined ? {} : { url: pageText(state, url, maxChars) })
    }),
    MAX_SNAPSHOT_HEADER_CHARS,
    Math.floor(queryBudgetOf(request.maxChars) / 2),
    1
  )
  const scope = JSON.stringify([PAGE_SCOPE.SELECTOR_TEST, callId, selector])
  const itemBudget = itemBudgetBeside(elements.length, request, scope, extra)
  const hits = new Map<DomElement, SelectorHit>()
  const hit = (element: DomElement) => {
    const known = hits.get(element) ?? hitFor(state, index, element, itemBudget)
    hits.set(element, known)
    return known
  }
  // Only the page's own hits are described: each costs a search for its locator.
  const size = (element: DomElement) => JSON.stringify(hit(element)).length
  const found = pageWith(elements, request, { scope, size }, extra)
  return { ...found, items: found.items.map(hit) }
}

/** Which elements a selector finds on the page an action left behind, rebuilt from the recorded DOM. A recorded page has no layout: a match says nothing of being visible or clickable. */
export function traceTestSelector(
  handle: TraceHandle,
  callId: string,
  selector: string,
  request: PageRequest = {}
): TraceSelectorTest {
  const budget = queryBudgetOf(request.maxChars)
  const state = traceStateOf(handle)
  const page = pageAt(state, actionByCallId(state.data, callId))
  const unavailable = (why: string) => ({
    callId,
    unavailable: pageText(state, why, Math.floor(budget / 2))
  })
  if (!page) {
    return unavailable(
      'The trace holds no recorded page at this action: none was open yet, or it is of a native app or from another tool. traceSnapshot lists the elements it does hold.'
    )
  }
  const shown = maskedPage(state, page.root, selector)
  if (!shown) {
    return unavailable(
      'The page is too large to mask, so no selector can be tried on it.'
    )
  }
  const index = indexDom(shown)
  const match = matchDom(index, selector, state.data.trace.metadata.runner)
  if ('problem' in match) {
    return unavailable(match.problem)
  }
  return pageOfHits(
    { state, index, callId, selector, url: page.url },
    match.elements,
    request
  )
}
