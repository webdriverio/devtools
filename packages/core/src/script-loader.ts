import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'

import {
  heldTraceItems,
  isBrowserInternalUrl,
  MAX_TRACE_DRAIN_ROUNDS,
  mergeDrainPayloads,
  schemeOf,
  withCaptureMask
} from '@wdio/devtools-shared'

import { CAPTURE_CALL_TIMED_OUT } from './capture-call-guard.js'
import { errorMessage } from './error.js'
import { captureMask } from './capture-mask.js'
import { withOrderRecording } from './order-recording.js'

const require = createRequire(import.meta.url)

export {
  COLLECTOR_READY_EXPRESSION,
  collectorDrainExpression
} from '@wdio/devtools-shared/page-scripts'

/**
 * Where the collector bundle sits relative to the RESOLVED package entry.
 *
 * Two shapes, because the entry is not always the built one. The package's own
 * `exports` points at `dist/script.js`, so the bundle is its neighbour — but
 * the repo tsconfig maps `@wdio/devtools-script` to `packages/script/src/
 * index.ts`, and every resolver that honours those paths lands there instead.
 * That includes `tsx`/`ts-node`, which is how `wdio run <conf>.ts` loads a
 * config: reading `script.js` beside the entry then ENOENTs on
 * `packages/script/src/script.js`, and because the callers only warn, DOM
 * capture is silently lost for the whole run.
 */
export function collectorSourceCandidates(entry: string): string[] {
  const dir = path.dirname(entry)
  return [
    path.join(dir, 'script.js'),
    path.join(dir, '..', 'dist', 'script.js')
  ]
}

/** The collector bundle's raw source, preceded by the run's mask policy. Callers wrap it for their own injection
 *  mechanism — an async IIFE for a `<script>` body, a function declaration for a
 *  BiDi preload script. */
export async function loadCollectorSource(): Promise<string> {
  const candidates = collectorSourceCandidates(
    require.resolve('@wdio/devtools-script')
  )
  const failures: string[] = []
  for (const candidate of candidates) {
    try {
      return withCaptureMask(
        withOrderRecording(await fs.readFile(candidate, 'utf-8')),
        captureMask()
      )
    } catch (err) {
      // Not this shape — record it and try the next, so a genuine failure
      // reports every place that was looked at rather than only the last.
      failures.push(`${candidate} (${errorMessage(err)})`)
    }
  }
  throw new Error(
    `collector bundle not found — is @wdio/devtools-script built? Looked at: ${failures.join('; ')}`
  )
}

/**
 * The collector bundle wrapped in an async IIFE so its top-level `await` works
 * inside a regular `<script>` element body. Used for instrumenting the document
 * that is loaded RIGHT NOW; documents created later are covered by the BiDi
 * preload script (`registerCollectorPreload`), which takes the raw source.
 */
export async function loadInjectableScript(): Promise<string> {
  return `(async function() { ${await loadCollectorSource()} })()`
}

/** The browser's own pages and inline documents carry no test-relevant DOM. */
function isInstrumentableDocument(url: string | undefined): boolean {
  return (
    Boolean(url) && !isBrowserInternalUrl(url!) && schemeOf(url!) !== 'data'
  )
}

/**
 * Drain the page-side collector, re-injecting it into the CURRENT document and
 * retrying once when it isn't there.
 *
 * Both injection mechanisms (BiDi preload script, `<script>` append) only cover
 * documents created AFTER the injection, so a document that loads across a
 * session swap — `browser.reloadSession()`, nightwatch cucumber's per-scenario
 * re-navigation — carries no collector. Without one the drain returns nothing
 * and the dashboard replays the PREVIOUS document's DOM for every action on the
 * new page (empty forms, stale screenshots) with no error anywhere. Re-injecting
 * into the live document costs one round trip and its startup anchors the
 * current DOM, so the replay recovers from the next action onward.
 *
 * `drain` must resolve to the collector payload, or a falsy value when the
 * collector isn't reachable — the same `typeof === 'undefined' ? null` atomic
 * probe every adapter already uses. `currentUrl` is only consulted on a miss,
 * to keep recovery off documents that aren't worth instrumenting.
 */
export async function drainCollectorWithRecovery<T>(opts: {
  drain: () => Promise<T | null | typeof CAPTURE_CALL_TIMED_OUT>
  injectIntoCurrentDocument: () => Promise<void>
  currentUrl?: () => Promise<string | undefined>
  log?: (level: 'info' | 'warn', message: string) => void
}): Promise<T | null> {
  const payload = await opts.drain()
  // A drain cut off by its ceiling found a collector that did not answer, not a missing one: re-injecting would wait again.
  if (payload === CAPTURE_CALL_TIMED_OUT) {
    return null
  }
  if (payload) {
    return drainHeldTraceData(payload, opts.drain, opts.log)
  }
  if (opts.currentUrl) {
    const url = await opts.currentUrl().catch(() => undefined)
    if (!isInstrumentableDocument(url)) {
      // A session's pre-navigation page has no collector by design; anchoring it
      // would add a phantom "document loaded" row to every run. An unreadable
      // url means the session is gone — nothing to recover into either.
      return null
    }
  }
  opts.log?.('info', 'Collector missing on the current document, re-injecting')
  try {
    await opts.injectIntoCurrentDocument()
  } catch (err) {
    // Best-effort: a failed recovery must not also lose the caller's drain.
    opts.log?.('warn', `Collector re-injection failed: ${errorMessage(err)}`)
    return null
  }
  const answer = await opts.drain()
  const recovered = answer === CAPTURE_CALL_TIMED_OUT ? null : answer
  if (!recovered) {
    opts.log?.(
      'warn',
      'Collector still unreachable after re-injection — DOM capture is stale for this document'
    )
    return null
  }
  return drainHeldTraceData(recovered, opts.drain, opts.log)
}

/** Drains again while the collector holds trace data a full reply could not carry, and returns the replies as one payload. */
export async function drainHeldTraceData<T>(
  payload: T,
  drain: () => Promise<T | null | typeof CAPTURE_CALL_TIMED_OUT>,
  log?: (level: 'info' | 'warn', message: string) => void
): Promise<T> {
  let merged = payload
  let held = heldTraceItems(payload)
  for (let round = 0; round < MAX_TRACE_DRAIN_ROUNDS && held > 0; round++) {
    let next: T | null | typeof CAPTURE_CALL_TIMED_OUT
    try {
      next = await drain()
    } catch (err) {
      log?.('warn', `Follow-up trace read failed: ${errorMessage(err)}`)
      return merged
    }
    if (!next || next === CAPTURE_CALL_TIMED_OUT || typeof next !== 'object') {
      return merged
    }
    // Both are collector replies: held > 0 only for an object, and next is checked above.
    merged = mergeDrainPayloads(
      merged as Record<string, unknown>,
      next as Record<string, unknown>
    ) as T
    held = heldTraceItems(next)
  }
  if (held > 0) {
    log?.(
      'warn',
      `The page still holds ${held} trace items after ${MAX_TRACE_DRAIN_ROUNDS} follow-up reads; they are read with the next drain`
    )
  }
  return merged
}

/**
 * Poll a readiness check until it returns true, or the attempts run out.
 * Defaults to 5 × 200ms = up to 1 second total — chosen empirically to cover
 * the async IIFE init time across browsers we test against.
 */
export async function pollUntilReady(
  check: () => Promise<boolean>,
  opts: { attempts?: number; intervalMs?: number; checkFirst?: boolean } = {}
): Promise<boolean> {
  const attempts = opts.attempts ?? 5
  const intervalMs = opts.intervalMs ?? 200
  // An appended script runs synchronously; sleeping first cost each navigation 200 ms.
  if (opts.checkFirst && (await check())) {
    return true
  }
  for (let i = 0; i < attempts; i++) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
    if (await check()) {
      return true
    }
  }
  return false
}
