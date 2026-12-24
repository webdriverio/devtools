// The short summary at the right of a test's row: what it did and how long it took.

import { formatDuration } from '../workbench/actionItems/duration.js'
import type { TestEntry } from './types.js'

const FINISHED = new Set(['passed', 'failed', 'skipped'])

const testsUnder = (entry: TestEntry): TestEntry[] =>
  entry.children.length ? entry.children.flatMap(testsUnder) : [entry]

/**
 * The part of a running entry's tests that finished, 0 to 1. Nothing while only
 * the last known test is left: WebdriverIO reports a test when it starts, so on
 * a first run there is always one left and the share would mean nothing.
 */
export function runProgress(entry: TestEntry): number | undefined {
  if (entry.state !== 'running') {
    return undefined
  }
  const tests = testsUnder(entry)
  const left = tests.filter(({ state }) => !FINISHED.has(state ?? '')).length
  return left > 1 ? 1 - left / tests.length : undefined
}

/** How long a test took; a row with children says nothing, since a tally of them changes with every result. */
export function entryMeta(entry: TestEntry): string {
  // A test that never ran reports an end equal to its start, which is no time it took.
  return !entry.children.length &&
    entry.state !== 'skipped' &&
    entry.state !== 'pending' &&
    entry.start !== undefined &&
    entry.end !== undefined
    ? formatDuration(entry.end - entry.start)
    : ''
}
