import { wallNow } from './own-clock.js'
import { getLogs, clearLogs } from './logger.js'
import { ConsoleLogCollector } from './collectors/consoleLogs.js'
import { NetworkRequestCollector } from './collectors/networkRequests.js'
import { ResourceTimingCollector } from './collectors/resourceTiming.js'
import { PageResourceCollector } from './collectors/pageResources.js'
import { OrderRecorder, recordsOrder } from './collectors/orderRecorder.js'
import { OrderReplay, replaysOrder } from './collectors/order-replay.js'
import {
  TRACE_DRAIN_MAX_BYTES,
  type OrderReplayResult,
  type OrderReplayStep,
  type PageSeq,
  type TraceDrainOptions
} from '@wdio/devtools-shared'
import { assignRef, hasRef, parseDocument } from './utils.js'
import { pageMask } from './masking.js'
import {
  emptyTraceData,
  joinTraceData,
  takeWithinBudget
} from './drain-budget.js'

/**
 * When THIS document came into existence, as epoch ms.
 *
 * The anchor must not be stamped with the drain's clock. A drain is forced from
 * Node whenever a collector might be fresh, which is always some time after the
 * navigation that created the document — a round trip at best, a whole page load
 * at worst — and several actions can run inside that gap. Stamped at drain time
 * the anchor lands after them, so they all replay the PREVIOUS page's DOM.
 *
 * `performance.timeOrigin` is this document's navigation start, which is exactly
 * the moment the anchor describes and is immune to which drain happens to
 * collect it. Falls back to the drain clock where it isn't exposed.
 */
function documentAnchorTime(): number {
  const origin = performance?.timeOrigin
  return typeof origin === 'number' && Number.isFinite(origin) && origin > 0
    ? Math.round(origin)
    : wallNow()
}

export class DataCollector {
  #metadata = {
    url: window.location.href,
    // Serialize viewport values explicitly — VisualViewport properties are
    // prototype getters and won't survive JSON.stringify otherwise.
    viewport: {
      width: window.visualViewport?.width ?? window.innerWidth,
      height: window.visualViewport?.height ?? window.innerHeight,
      offsetLeft: window.visualViewport?.offsetLeft ?? 0,
      offsetTop: window.visualViewport?.offsetTop ?? 0,
      scale: window.visualViewport?.scale ?? 1
    }
  }
  #errors: string[] = []
  #mutations: TraceMutation[] = []
  /** What earlier drains left for this one once their reply was full. */
  #held = emptyTraceData()
  /** Whether THIS collector has emitted its full-DOM anchor. Instance-scoped on
   *  purpose: the document's refs outlive a replaced collector, so keying on
   *  them made a re-injected collector unable to anchor at all. */
  #anchored = false
  #consoleLogs = new ConsoleLogCollector()
  // Built before the network collector patches fetch, so its reads are not the page's requests.
  #pageResources = new PageResourceCollector(
    typeof window.fetch === 'function' ? window.fetch.bind(window) : undefined
  )
  /** Built before the network collector, which reports each answer to it; absent without `recordOrder`. */
  #order = recordsOrder()
    ? new OrderRecorder(replaysOrder() ? new OrderReplay() : undefined)
    : undefined
  #networkRequests = new NetworkRequestCollector(this.#order)
  /** The document's own record of every load, which is the only network
   *  source a browser without BiDi has. Given the patch's claims so a fetch
   *  both of them saw is reported once, with the patch's headers and body. */
  #resourceTiming = new ResourceTimingCollector(
    (url, startTime, entry) =>
      this.#networkRequests.consumeClaim(url, startTime, entry),
    this.#pageResources
  )

  captureError(err: Error) {
    const error = err.stack || err.message
    this.#errors.push(error)
  }

  captureMutation(mutations: TraceMutation[]) {
    this.#mutations.push(...mutations)
  }

  /** Force a full-DOM anchor of the CURRENT document, unless it was already
   *  anchored. The initial anchor runs asynchronously (after `waitForBody`), so
   *  the destination of a closing navigation — e.g. a logout landing back on the
   *  login page as the last action — may not be anchored yet when the final
   *  drain fires at teardown. Skipped when the root already carries a ref (the
   *  async anchor won the race): re-running assignRef would renumber descendants
   *  and desync every prior mutation. */
  captureCurrentDom() {
    if (this.#anchored) {
      return
    }
    this.#anchored = true
    // Only number the tree when it isn't numbered yet. A re-injected collector
    // lands on a document a PREVIOUS collector already ref'd; re-running
    // assignRef would renumber every descendant and desync prior mutations,
    // but refusing to anchor at all loses the document entirely — which is what
    // made a navigation destination's DOM vanish from the trace.
    if (!hasRef(document.documentElement)) {
      assignRef(document.documentElement)
    }
    this.captureMutation([
      {
        type: 'childList',
        url: window.location.href,
        timestamp: documentAnchorTime(),
        addedNodes: [parseDocument(document.documentElement)],
        removedNodes: []
      }
    ])
  }

  reset() {
    this.#errors = []
    this.#mutations = []
    this.#held = emptyTraceData()
    // `#anchored` deliberately survives a reset so a later drain doesn't
    // re-emit the whole document.
    this.#consoleLogs.clear()
    this.#networkRequests.clear()
    this.#resourceTiming.clear()
    this.#order?.clear()
    clearLogs()
  }

  getMetadata() {
    return this.#metadata
  }

  /** Where this document is in its event order now, for the command about to run; null without `recordOrder`. */
  orderMark(): PageSeq | null {
    return this.#order?.mark() ?? null
  }

  /** One step of an ordered replay (`OrderReplayStep`); null where this document is not replaying in order. */
  orderReplay(step: OrderReplayStep): Promise<OrderReplayResult> | null {
    return this.#order?.replay(step) ?? null
  }

  /** The mask selector list, read by the element scripts so an action snapshot masks what the DOM stream masks. */
  maskSelector(): string | null {
    return pageMask.selector
  }

  /** `opts.resources` is set by a trace-mode drain alone; without it nothing is read back or returned. */
  getTraceData(opts?: TraceDrainOptions) {
    const buffered = joinTraceData(this.#held, {
      errors: this.#errors,
      mutations: this.#mutations,
      consoleLogs: this.#consoleLogs.getArtifacts(),
      networkRequests: [
        ...this.#networkRequests.getArtifacts(),
        ...this.#resourceTiming.getArtifacts()
      ].sort((a, b) => a.startTime - b.startTime),
      traceLogs: getLogs(),
      orderEvents: this.#order?.getArtifacts() ?? []
    })
    this.reset()
    const { sent, held, heldCount, bytes } = takeWithinBudget(buffered)
    this.#held = held
    // A lone item over the drain budget fills this reply; resources wait for the next.
    const resources = this.#pageResources.drain(
      opts,
      bytes <= TRACE_DRAIN_MAX_BYTES
    )
    const replayBlocked = this.#networkRequests.takeReplayBlocked()
    return {
      ...sent,
      ...(replayBlocked.length > 0 ? { replayBlocked } : {}),
      metadata: this.getMetadata(),
      ...resources,
      pendingTraceData: heldCount
    } as const
  }
}

export type DataCollectorType = DataCollector

const installed = window.wdioTraceCollector
// Two injections racing past one presence probe must not replace the collector.
export const alreadyInstalled = installed !== undefined
export const collector =
  installed ?? (window.wdioTraceCollector = new DataCollector())
