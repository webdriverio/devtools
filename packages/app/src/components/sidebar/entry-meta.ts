// The short summary at the right of a test's row: what it did and how long it took.

import { formatDuration } from '../workbench/actionItems/duration.js'
import type { ActionScope } from './entry-actions.js'
import type { TestEntry } from './types.js'

/** A test's `7 · 1.20s`; a row with children says nothing, since a tally of them changes with every result. */
export function entryMeta(
  entry: TestEntry,
  ...scopes: (ActionScope | undefined)[]
): string {
  if (entry.children.length) {
    return ''
  }
  const actions = scopes.reduce(
    (count, scope) => count + (scope?.commands.length ?? 0),
    0
  )
  // A test that never ran reports an end equal to its start, which is no time it took.
  const ran =
    entry.state !== 'skipped' &&
    entry.state !== 'pending' &&
    entry.start !== undefined &&
    entry.end !== undefined
      ? formatDuration(entry.end - entry.start)
      : ''
  return [actions ? String(actions) : '', ran].filter(Boolean).join(' · ')
}
