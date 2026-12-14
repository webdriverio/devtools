// Writes the `trace.order` entry: the page events a `recordOrder` run saw, in the order it saw them.

import type { OrderEvent } from '@wdio/devtools-shared'

/** One `OrderEvent` per line, or nothing when the run recorded no order. Times stay on each page's own clock, as recorded. */
export function buildOrderNdjson(
  events: readonly OrderEvent[] | undefined
): Buffer {
  return events?.length
    ? Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n')
    : Buffer.alloc(0)
}
