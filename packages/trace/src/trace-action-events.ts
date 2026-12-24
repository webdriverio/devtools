// Builds the before/after action events of the exported trace stream,
// including tracingGroup test boundaries and frame-snapshot ref stamping.

import type {
  CommandLog,
  CommandNode,
  PageSeq,
  TestMetadataMap
} from '@wdio/devtools-shared'
import {
  commandFailure,
  locatorsMatch,
  nestCommands,
  retriedRows,
  POINTABLE_METHODS
} from '@wdio/devtools-shared'
import { type TraceAction } from '@wdio/devtools-shared'
import { actionResolver } from './ending-lookups.js'
import { callSourceToStack, type StackFrame } from './trace-sources.js'
import type { FrameSnapshotIndex } from './trace-frame-snapshots.js'
import {
  groupFailures,
  rowlessFailures,
  type GroupFailure
} from './group-failures.js'
import { buildParamsAndTitle } from './trace-action-params.js'
import { buildGroupPath } from './trace-hierarchy.js'

export interface BeforeEvent {
  type: 'before'
  callId: string
  startTime: number
  class: string
  method: string
  pageId: string
  params: Record<string, unknown>
  title: string
  /** Trace-viewer API name (e.g. 'page.goBack', 'element.click'). */
  apiName: string
  /** CallId of the action whose execution issued this one, else of the Tracing.tracingGroup that wraps it (if any). */
  parentId?: string
  /** User-code frame the command was issued from, when captured. */
  stack?: StackFrame[]
  /** Frame-snapshot name rendered as the action's before state. */
  beforeSnapshot?: string
  /** Extension field, with `recordOrder`: where the command started in its page's `trace.order` sequence. */
  pageSeq?: PageSeq
}

export interface AfterEvent {
  type: 'after'
  callId: string
  endTime: number
  error?: { message: string }
  /** A poll's error under a wait that passed: kept for the player, never read as a failed action. */
  retriedError?: { message: string }
  /** Command return value (e.g. the text getText resolved to). */
  result?: unknown
  /** CallId of the Tracing.tracingGroup that wraps this action (if any). */
  parentId?: string
  /** Frame-snapshot name rendered as the action's after state. */
  afterSnapshot?: string
  /** Page-coordinate hit point (centre of the matched element) for pointer
   *  actions — drives the player's click marker + timeline pointer glyph. */
  point?: { x: number; y: number }
}

// Serialized command results over this size are dropped from the trace — a
// huge execute() return shouldn't bloat every action line.
const MAX_RESULT_BYTES = 64 * 1024

/** JSON-safe command result within the size cap; undefined when absent,
 *  oversized, or not serializable. */
function serializableResult(result: unknown): unknown {
  if (result === undefined) {
    return undefined
  }
  try {
    const json = JSON.stringify(result)
    if (json === undefined || json.length > MAX_RESULT_BYTES) {
      return undefined
    }
    return JSON.parse(json)
  } catch {
    return undefined
  }
}

export type ActionEvent = BeforeEvent | AfterEvent

interface ActionStream {
  events: ActionEvent[]
  prevEndMs: number
  callCounter: number
  /** Currently-open tracingGroup path, outermost first (feature→scenario→step).
   *  Actions nest under the innermost entry. */
  openGroups: OpenGroup[]
  failures: Map<string, GroupFailure>
}

interface OpenGroup {
  uid: string
  callId: string
  /** Told once the group closes. */
  failure?: string
}

function closeGroupsFrom(stream: ActionStream, from: number): void {
  // Innermost-first so nested after events stay balanced.
  for (let i = stream.openGroups.length - 1; i >= from; i--) {
    const { callId, failure } = stream.openGroups[i]
    stream.events.push({
      type: 'after',
      callId,
      endTime: stream.prevEndMs,
      ...(failure ? { error: { message: failure } } : {})
    })
  }
  stream.openGroups.length = Math.max(0, from)
}

// Diff the command's desired group path (feature→scenario→step, or just the
// test) against the open stack: close the diverged tail, then open the new tail
// with parentId chaining so the reader nests them. Actions then reference the
// innermost open group. A path of length ≤1 with no ancestry/step reproduces
// the previous single-group-per-test output.
function syncGroups(
  stream: ActionStream,
  cmd: CommandLog,
  pageId: string,
  wallTime: number,
  testMetadata?: TestMetadataMap
): void {
  const desired = buildGroupPath(cmd, testMetadata)
  let common = 0
  while (
    common < stream.openGroups.length &&
    common < desired.length &&
    stream.openGroups[common].uid === desired[common].uid
  ) {
    common++
  }
  closeGroupsFrom(stream, common)
  for (let i = common; i < desired.length; i++) {
    stream.callCounter++
    const callId = `call@${stream.callCounter}`
    const parentId = stream.openGroups[i - 1]?.callId
    const groupBefore: BeforeEvent = {
      type: 'before',
      callId,
      startTime: Math.max(
        stream.prevEndMs,
        (cmd.startTime ?? cmd.timestamp) - wallTime
      ),
      class: 'Tracing',
      method: 'tracingGroup',
      pageId,
      params: { name: desired[i].title },
      title: desired[i].title,
      apiName: 'tracing.tracingGroup'
    }
    if (parentId) {
      groupBefore.parentId = parentId
    }
    stream.events.push(groupBefore)
    stream.openGroups.push({ uid: desired[i].uid, callId })
  }
  for (const group of stream.openGroups) {
    const failure = stream.failures.get(group.uid)
    if (failure?.last === cmd) {
      group.failure = failure.message
    }
  }
}

/** Centre of the element a pointer action matched, from the captured element
 *  rects at the command's completion. Undefined for non-pointer actions, a
 *  non-string selector, or a selector absent from the captured elements (e.g. a
 *  WDIO text/xpath locator `getSelector` didn't reproduce). A runner that acts
 *  through a resolved element handle leaves nothing selector-shaped in `args`
 *  (Selenium: the handle is the receiver, the args hold only the typed value), so
 *  the row's recorded locator is read first. */
function resolveActionPoint(
  action: TraceAction,
  cmd: CommandLog,
  snapshotIndex?: FrameSnapshotIndex
): { x: number; y: number } | undefined {
  if (action.class !== 'Element' || !POINTABLE_METHODS.has(action.method)) {
    return undefined
  }
  const selector = cmd.selector ?? cmd.args?.[0]
  if (typeof selector !== 'string') {
    return undefined
  }
  const elements = snapshotIndex?.elementsAt(cmd.timestamp)
  for (const el of elements ?? []) {
    // Narrow the unknown element record at the boundary (element-scripts shape).
    const e = el as {
      selector?: string
      boundingBox?: { x: number; y: number; width: number; height: number }
    }
    if (e.selector && locatorsMatch(e.selector, selector) && e.boundingBox) {
      const bb = e.boundingBox
      return { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 }
    }
  }
  return undefined
}

function buildAfterEvent(
  cmd: CommandLog,
  action: TraceAction,
  callId: string,
  endMs: number,
  ctx: EmitContext
): AfterEvent {
  const { snapshotIndex } = ctx
  const afterEvent: AfterEvent = { type: 'after', callId, endTime: endMs }
  const error = commandFailure(cmd, action)
  if (error && ctx.retried.has(cmd)) {
    afterEvent.retriedError = error
  } else if (error) {
    afterEvent.error = error
  }
  const result = serializableResult(cmd.result)
  if (result !== undefined) {
    afterEvent.result = result
  }
  const afterName = snapshotIndex?.claimAfter(cmd.timestamp, callId)
  if (afterName) {
    afterEvent.afterSnapshot = afterName
  }
  const point = resolveActionPoint(action, cmd, snapshotIndex)
  if (point) {
    afterEvent.point = point
  }
  return afterEvent
}

function pushBefore(
  stream: ActionStream,
  cmd: CommandLog,
  action: TraceAction,
  pageId: string,
  wallTime: number,
  parentCallId: string | undefined,
  snapshotIndex?: FrameSnapshotIndex
): { callId: string; startMs: number } {
  stream.callCounter++
  const callId = `call@${stream.callCounter}`
  // Command invocation timestamp, falling back to completion when absent.
  const rawStartMs = (cmd.startTime ?? cmd.timestamp) - wallTime
  // Floor at prevEndMs to prevent visual overlap with the previous action.
  const startMs = Math.max(stream.prevEndMs, rawStartMs)
  const { params, title } = buildParamsAndTitle(action, cmd)
  const beforeEvent: BeforeEvent = {
    type: 'before',
    callId,
    startTime: startMs,
    class: action.class,
    method: action.method,
    pageId,
    params,
    title,
    apiName: `${action.class.toLowerCase()}.${action.method}`,
    parentId:
      parentCallId ?? stream.openGroups[stream.openGroups.length - 1]?.callId
  }
  const stack = callSourceToStack(cmd.callSource)
  if (stack) {
    beforeEvent.stack = stack
  }
  const beforeName = snapshotIndex?.beforeName()
  if (beforeName) {
    beforeEvent.beforeSnapshot = beforeName
  }
  if (cmd.pageSeq) {
    beforeEvent.pageSeq = cmd.pageSeq
  }
  stream.events.push(beforeEvent)
  return { callId, startMs }
}

interface EmitContext {
  pageId: string
  wallTime: number
  snapshotIndex?: FrameSnapshotIndex
  retried: ReadonlySet<CommandLog>
  actionOf: ReturnType<typeof actionResolver>
}

// A row's before, then the rows it issued (nested under its callId), then its after: the after closes once the last
// child has, so the player draws the children inside the parent's span. A row the vocabulary drops passes its
// children up to the level it would have held.
function emitNode(
  stream: ActionStream,
  node: CommandNode,
  ctx: EmitContext,
  parentCallId?: string
): void {
  const cmd = node.command
  const action = ctx.actionOf(cmd)
  if (!action) {
    for (const child of node.children) {
      emitNode(stream, child, ctx, parentCallId)
    }
    return
  }
  const { callId, startMs } = pushBefore(
    stream,
    cmd,
    action,
    ctx.pageId,
    ctx.wallTime,
    parentCallId,
    ctx.snapshotIndex
  )
  if (node.children.length) {
    stream.prevEndMs = startMs
    for (const child of node.children) {
      emitNode(stream, child, ctx, callId)
    }
  }
  // +1ms minimum duration so an `after` never precedes its parsed `before`.
  const endMs = Math.max(
    startMs + 1,
    cmd.timestamp - ctx.wallTime,
    node.children.length ? stream.prevEndMs : 0
  )
  const after = buildAfterEvent(cmd, action, callId, endMs, ctx)
  stream.events.push(after)
  stream.prevEndMs = endMs
}

export function buildActionEvents(
  commands: CommandLog[],
  pageId: string,
  wallTime: number,
  testMetadata?: TestMetadataMap,
  snapshotIndex?: FrameSnapshotIndex
): ActionEvent[] {
  // Process in chronological order, not insertion order. Deferred rows (e.g.
  // Nightwatch native asserts, finalized in one batch at test-end) are appended
  // late but carry their real call-time `startTime`; since pushBefore floors
  // each start at the running prevEndMs, out-of-order input would clamp those
  // late rows to the end of the timeline (clustering them after the last real
  // command). A stable sort by start time restores true positions. `sequence`
  // then breaks ties the millisecond clock can't: a deferred row issued
  // microseconds before the command that follows it reads as the same
  // `startTime`, and insertion order put it after — which is how an assert that
  // ran on the secure page landed below the logout click it preceded. Each
  // command owns its own before/after pair, so pairing is unaffected.
  const ordered = [...commands].sort(
    (a, b) =>
      (a.startTime ?? a.timestamp) - (b.startTime ?? b.timestamp) ||
      (a.sequence ?? 0) - (b.sequence ?? 0)
  )
  const ctx: EmitContext = {
    pageId,
    wallTime,
    snapshotIndex,
    retried: retriedRows(ordered),
    actionOf: actionResolver(ordered, testMetadata)
  }
  const nodes = nestCommands(ordered)
  const shown = new Set(nodes.filter((node) => hasAction(node, ctx)))
  const stream: ActionStream = {
    events: [],
    prevEndMs: 0,
    callCounter: 0,
    openGroups: [],
    failures: groupFailures(
      [...shown].map((node) => ({
        command: node.command,
        failed: hasFailed(node, ctx)
      })),
      testMetadata
    )
  }
  const rowless = rowlessFailures(
    [...shown].map((node) => node.command),
    testMetadata
  )
  const showRowless = (until: number) => {
    while (rowless.length && rowless[0].last.timestamp <= until) {
      const failure = rowless.shift()!
      const { last } = failure
      stream.failures.set(last.testUid!, failure)
      syncGroups(stream, last, pageId, wallTime, testMetadata)
      stream.prevEndMs = Math.max(stream.prevEndMs, last.timestamp - wallTime)
    }
  }
  for (const node of nodes) {
    if (shown.has(node)) {
      showRowless(node.command.startTime ?? node.command.timestamp)
      syncGroups(stream, node.command, pageId, wallTime, testMetadata)
    }
    emitNode(stream, node, ctx)
  }
  showRowless(Number.POSITIVE_INFINITY)
  closeGroupsFrom(stream, 0)
  return stream.events
}

// A dropped row with no mapped descendant emits nothing, so it must not open or close a test group either.
function hasAction(node: CommandNode, ctx: EmitContext): boolean {
  return (
    Boolean(ctx.actionOf(node.command)) ||
    node.children.some((child) => hasAction(child, ctx))
  )
}

/** The row, or for a dropped one a row it issued, is a failed action. */
function hasFailed(
  { command, children }: CommandNode,
  ctx: EmitContext
): boolean {
  const action = ctx.actionOf(command)
  return action
    ? !ctx.retried.has(command) && Boolean(commandFailure(command, action))
    : children.some((child) => hasFailed(child, ctx))
}
