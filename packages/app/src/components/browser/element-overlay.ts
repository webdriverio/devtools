// Draws the "element overlay" — a labeled, click-to-copy box over each locator
// the test interacted with — INSIDE the replayed iframe's document, so the
// boxes inherit the iframe's scale transform (no manual coordinate math). Kept
// out of snapshot.ts so that file stays focused on capture/replay.

import { isXPathLocator } from '@wdio/devtools-shared'

const OVERLAY_CLASS = '__wdio-el-overlay__'
export const MUTATION_SELECTOR = '__mutation-highlight__'
const TRIED_CLASS = '__wdio-tried-selector__'
const AIM_CLASS = '__wdio-pick-aim__'
/** Anything the player draws over a replayed page, which is not part of that page. */
export const PLAYER_MARK_SELECTOR = `.${OVERLAY_CLASS}, .${TRIED_CLASS}, .${AIM_CLASS}, .${MUTATION_SELECTOR}`

export interface OverlayHandlers {
  /** Click a box — copy its locator + jump to the A11y row (selector + name). */
  onPick: (selector: string, label: string) => void
  /** Hover a box — reveal the matching a11y-tree row (by selector, else by the
   *  element's accessible name for locators the serializer captured a different
   *  way, e.g. the test's `button[type=submit]` vs the tree's
   *  `//button[contains(., "Login")]`). */
  onHover?: (selector: string, label: string) => void
  onLeave?: () => void
}

export function clearElementOverlay(
  iframe: HTMLIFrameElement | null | undefined
): void {
  iframe?.contentDocument
    ?.querySelectorAll(`.${OVERLAY_CLASS}`)
    .forEach((node) => node.remove())
}

/** Cheap accessible-name approximation for cross-referencing the a11y tree —
 *  the visible label a screen reader would announce, not the raw value. */
function elementLabel(el: Element): string {
  const aria = el.getAttribute('aria-label')?.trim()
  if (aria) {
    return aria
  }
  const text = el.textContent?.trim()
  if (text) {
    return text
  }
  return el.getAttribute('placeholder')?.trim() ?? ''
}

/** `XPathResult.FIRST_ORDERED_NODE_TYPE`, read as a literal so the resolver
 *  doesn't depend on the constant being reachable from this realm. */
const XPATH_FIRST_ORDERED_NODE = 9

/** First node an XPath locator matches, as the frameworks' own `By.xpath` /
 *  `useXpath` do. Element-only: an expression selecting an attribute or text
 *  node has nothing to draw a box over. */
function resolveXPath(doc: Document, expression: string): Element | null {
  try {
    const node = doc.evaluate(
      expression,
      doc,
      null,
      XPATH_FIRST_ORDERED_NODE,
      null
    ).singleNodeValue
    // nodeType, not `instanceof Element`: the replayed nodes belong to the
    // iframe's realm, where the parent document's constructors don't match.
    return node?.nodeType === 1 ? (node as Element) : null
  } catch {
    // Malformed expression, or a document with no XPath engine.
    return null
  }
}

/** Resolve a test locator in the replayed document: XPath first, then native
 *  CSS, then the WebdriverIO text-selectors querySelector can't parse
 *  (`tag=Exact`, `tag*=Contains`, and their tag-less forms) — those still arrive
 *  from hand-written WDIO tests and from traces recorded before the capture
 *  became portable. Returns the deepest text match so a container that merely
 *  encloses the text isn't boxed over the real element. Returns null when
 *  nothing matches (locator absent on this page). */
export function resolveTestSelector(
  doc: Document,
  selector: string
): Element | null {
  if (isXPathLocator(selector)) {
    return resolveXPath(doc, selector)
  }
  try {
    const css = doc.querySelector(selector)
    if (css) {
      return css
    }
  } catch {
    // Not valid CSS — try the WDIO text-selector forms below.
  }
  // WDIO text-selector: `tag=Exact` / `tag*=Contains` (tag optional). Parsed by
  // hand — a single regex for it trips the redos linter. querySelector already
  // handled every real CSS form above (incl. `[attr*=v]`), so anything with a
  // non-tag head here is junk and bails.
  const eq = selector.indexOf('=')
  if (eq < 0) {
    return null
  }
  const text = selector.slice(eq + 1).trim()
  let head = selector.slice(0, eq)
  const exact = !head.endsWith('*')
  if (!exact) {
    head = head.slice(0, -1)
  }
  if (!text || (head && !/^[a-zA-Z][\w-]*$/.test(head))) {
    return null
  }
  const hits = Array.from(doc.querySelectorAll(head || '*')).filter((el) => {
    const elText = (el.textContent || '').trim()
    return exact ? elText === text : elText.includes(text)
  })
  return (
    hits.find(
      (el) => !hits.some((other) => other !== el && el.contains(other))
    ) ??
    hits[hits.length - 1] ??
    null
  )
}

interface BoxLook {
  className: string
  label: string
  colour: string
  style: string
}

/** Room a box's label takes above it; nearer the top of the page it hangs below instead. */
const LABEL_HEIGHT = 15

/** How much larger a mark is drawn, since the page around it is shown shrunk to fit its frame. */
function markScale(doc: Document): number {
  const frame = doc.defaultView?.frameElement as HTMLElement | null | undefined
  const shown = frame?.getBoundingClientRect().width
  return shown ? Math.max(1, frame!.offsetWidth / shown) : 1
}

function placeBox(box: HTMLElement, doc: Document, rect: DOMRect): void {
  const labelHeight = LABEL_HEIGHT * markScale(doc)
  const { scrollX = 0, scrollY = 0 } = doc.defaultView ?? {}
  box.style.top = `${scrollY + rect.top}px`
  box.style.left = `${scrollX + rect.left}px`
  box.style.width = `${rect.width}px`
  box.style.height = `${rect.height}px`
  const label = box.firstElementChild as HTMLElement | null
  if (label) {
    label.style.top =
      scrollY + rect.top < labelHeight ? '100%' : `-${labelHeight}px`
  }
}

/** A labelled box over `rect`, in the replayed page's own coordinates. */
function drawBox(
  doc: Document,
  rect: DOMRect,
  { className, label, colour, style }: BoxLook
): HTMLElement {
  const scale = markScale(doc)
  const box = doc.createElement('div')
  box.className = className
  box.setAttribute(
    'style',
    `position:absolute;box-sizing:border-box;outline:${1.5 * scale}px solid ${colour};z-index:9999;${style}`
  )
  const tag = doc.createElement('div')
  tag.textContent = label
  tag.setAttribute(
    'style',
    `position:absolute;left:-1px;font:${10 * scale}px/1.4 ui-monospace,monospace;background:${colour};color:#06222e;padding:0 .4em;white-space:nowrap;border-radius:.3em .3em 0 0;`
  )
  box.appendChild(tag)
  placeBox(box, doc, rect)
  doc.body.appendChild(box)
  return box
}

/** Most boxes drawn for one tried selector; `div` on a large page matches thousands. */
const MAX_TRIED_BOXES = 200

/** Stops the boxes on a page from following what they mark. */
const followed = new WeakMap<Document, () => void>()

/** Numbers what a tried selector matches; the first, which a single-element lookup returns, stands out. */
export function drawTriedMatches(
  doc: Document,
  elements: readonly Element[]
): void {
  clearTriedMatches(doc)
  if (!doc.body) {
    return
  }
  // All measured before the first is drawn, or each box would lay the page out again.
  const marked = elements.slice(0, MAX_TRIED_BOXES)
  const measure = () => marked.map((el) => el.getBoundingClientRect())
  const boxes = measure().map((rect, at) =>
    drawBox(doc, rect, {
      className: TRIED_CLASS,
      label: String(at + 1),
      colour: at === 0 ? '#46c96a' : '#f2b84b',
      style: `pointer-events:none;background:${at === 0 ? 'rgba(70,201,106,0.2)' : 'rgba(242,184,75,0.12)'};`
    })
  )
  // A scrolling part of the page moves its contents, not the boxes drawn over them.
  const follow = () =>
    measure().forEach((rect, at) => placeBox(boxes[at]!, doc, rect))
  doc.addEventListener('scroll', follow, { capture: true, passive: true })
  followed.set(doc, () => doc.removeEventListener('scroll', follow, true))
}

export function clearTriedMatches(doc: Document | null | undefined): void {
  if (doc) {
    followed.get(doc)?.()
    followed.delete(doc)
  }
  doc?.querySelectorAll(`.${TRIED_CLASS}`).forEach((node) => node.remove())
}

/** One box that follows the pointer from element to element while picking. */
export function drawPickAim(
  doc: Document,
  target: Element,
  label: string
): void {
  const rect = target.getBoundingClientRect()
  const box = doc.querySelector<HTMLElement>(`.${AIM_CLASS}`)
  if (box?.firstElementChild) {
    box.firstElementChild.textContent = label
    placeBox(box, doc, rect)
    return
  }
  const still = doc.defaultView?.matchMedia(
    '(prefers-reduced-motion: reduce)'
  ).matches
  drawBox(doc, rect, {
    className: AIM_CLASS,
    label,
    colour: '#ff8a4c',
    style: `pointer-events:none;border-radius:3px;background:rgba(255,138,76,0.18);${still ? '' : 'transition:top .14s ease-out,left .14s ease-out,width .14s ease-out,height .14s ease-out;'}`
  })
}

export function clearPickAim(doc: Document | null | undefined): void {
  doc?.querySelectorAll(`.${AIM_CLASS}`).forEach((node) => node.remove())
}

/**
 * Outline each locator the test used that resolves on the replayed page,
 * labelled with the locator and copying it on click. A locator absent from the
 * current page (e.g. the element a click navigated away from) draws no box.
 */
export function drawElementOverlay(
  iframe: HTMLIFrameElement | null | undefined,
  selectors: string[],
  handlers: OverlayHandlers
): number {
  const docEl = iframe?.contentDocument
  if (!docEl?.body) {
    return 0
  }
  clearElementOverlay(iframe)
  // Force a synchronous layout flush before measuring. #sizeSnapshotToViewport
  // strips + restores the iframe's inline size in the same frame that draws the
  // overlay, so the content reflow to full width is still pending — reading
  // rects now would capture the transient narrow-breakpoint layout (boxes end up
  // low + oversized). Reading offsetHeight settles layout first.
  void docEl.documentElement.offsetHeight
  let drawn = 0
  for (const selector of selectors) {
    const el = resolveTestSelector(docEl, selector)
    if (!el) {
      continue
    }
    drawn++
    const name = elementLabel(el)
    const box = drawBox(docEl, el.getBoundingClientRect(), {
      className: OVERLAY_CLASS,
      label: selector,
      colour: '#38bdf8',
      style: 'background:rgba(56,189,248,0.12);cursor:pointer;'
    })
    box.title = `Copy locator: ${selector}`
    box.addEventListener('click', (e) => {
      e.stopPropagation()
      handlers.onPick(selector, name)
    })
    box.addEventListener('mouseenter', () => handlers.onHover?.(selector, name))
    box.addEventListener('mouseleave', () => handlers.onLeave?.())
  }
  return drawn
}
