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
import type { TracePlayerData } from '@wdio/devtools-shared'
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
/** A word a developer wrote. A typed password can be the same word, and `#password` must still find its field. */
const PLAIN_NAME = /^[a-z_\s-]+$/i
/** Past this an element is a part of the page, not a text whose words sit in elements of their own. */
const MAX_SPLIT_TEXT_CHARS = 1_000

const textIn = (node: DomNode): string =>
  typeof node === 'string' ? node : node.children.map(textIn).join('')

function withoutText(node: DomNode): DomNode[] {
  return typeof node === 'string'
    ? []
    : [{ ...node, children: node.children.flatMap(withoutText) }]
}

/** The page as a result may show it, so that a selector cannot find out a value the results mask. */
function maskedPage(state: TraceState, element: DomElement): DomElement {
  const children = element.children.map((node) =>
    typeof node === 'string'
      ? matchedText(state, node)
      : maskedPage(state, node)
  )
  const text = children.length > 1 ? children.map(textIn).join('') : ''
  const masked =
    text.length > MAX_SPLIT_TEXT_CHARS ? text : matchedText(state, text)
  return {
    tag: element.tag,
    attributes: Object.fromEntries(
      Object.entries(element.attributes).map(([name, value]) => [
        name,
        NAMING_ATTRIBUTES.has(name) && PLAIN_NAME.test(value)
          ? value
          : matchedText(state, value)
      ])
    ),
    // A value split over several elements shows only in their joined text.
    children:
      masked === text ? children : [masked, ...children.flatMap(withoutText)]
  }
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
  return fitted(
    (maxChars) => ({
      tag: pageText(state, element.tag, maxChars),
      ...(text
        ? { text: pageText(state, text, Math.min(MAX_TITLE_CHARS, maxChars)) }
        : {}),
      ...(isAlone ? { locator: pageText(state, locator, maxChars) } : {})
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
  const index = indexDom(maskedPage(state, page.root))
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
