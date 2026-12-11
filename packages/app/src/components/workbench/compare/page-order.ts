import type { OrderEvent } from '@wdio/devtools-shared'

/** Events a page-order line names before it counts the rest. */
const MAX_NAMED_EVENTS = 8

/** Longest path a label shows; a longer one keeps its start and end, and the line's title has it whole. */
const MAX_PATH = 40

function pathOf(url: string | undefined, full: boolean): string {
  if (!url) {
    return ''
  }
  if (full) {
    return url
  }
  let path = url
  try {
    path = new URL(url).pathname
  } catch {
    // A relative URL the recorder could not resolve is shown as recorded.
  }
  return path.length > MAX_PATH
    ? `${path.slice(0, 18)}…${path.slice(-(MAX_PATH - 19))}`
    : path
}

function describeEvent(event: OrderEvent, full: boolean): string | undefined {
  const call = event.call ? ` (call ${event.call + 1})` : ''
  switch (event.kind) {
    case 'answer':
      return `answer ${pathOf(event.url, full)}${call}`
    case 'answer-failed':
      return `failed ${pathOf(event.url, full)}${call}`
    case 'timer':
      return event.repeat ? 'interval' : 'timer'
    case 'input':
      return event.input ?? 'input'
    default:
      // Animation frames come every 16 ms and would bury the order that matters.
      return undefined
  }
}

/**
 * The order a run's pages saw their answers, timers and input in, as one line: `answer /settings › timer › answer /user ›
 * click`, a new page marked where one started. Short names each request by its path and names the first
 * `MAX_NAMED_EVENTS`, counting the rest, so the line stays one line; full names every event by its whole URL, for the
 * line's title. Undefined when the run recorded nothing to name.
 */
export function describePageOrder(
  events: readonly OrderEvent[] | undefined,
  full = false
): string | undefined {
  const named: string[] = []
  let doc: number | undefined
  for (const event of events ?? []) {
    const label = describeEvent(event, full)
    if (!label) {
      continue
    }
    if (doc !== undefined && event.doc !== doc) {
      named.push('new page')
    }
    doc = event.doc
    named.push(label)
  }
  if (named.length === 0) {
    return undefined
  }
  const more = full ? 0 : named.length - MAX_NAMED_EVENTS
  return more > 0
    ? `${named.slice(0, MAX_NAMED_EVENTS).join(' › ')} › +${more} more`
    : named.join(' › ')
}
